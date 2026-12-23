/*
 * RemoteServerEventListener.java
 *
 * Copyright (C) 2022 by Posit Software, PBC
 *
 * Unless you have received this program directly from Posit Software pursuant
 * to the terms of a commercial license agreement with Posit Software, then
 * this program is licensed to you under the terms of version 3 of the
 * GNU Affero General Public License. This program is distributed WITHOUT
 * ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
 * AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
 *
 */
package org.rstudio.studio.client.server.remote;

import com.google.gwt.core.client.GWT;
import com.google.gwt.core.client.JsArray;
import com.google.gwt.core.client.Scheduler;
import com.google.gwt.user.client.Timer;
import com.google.gwt.user.client.Window;
import com.google.gwt.user.client.Window.ClosingEvent;
import com.google.gwt.user.client.Window.ClosingHandler;

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.jsonrpc.RpcError;
import org.rstudio.core.client.jsonrpc.RpcRequest;
import org.rstudio.core.client.jsonrpc.RpcRequestCallback;
import org.rstudio.core.client.jsonrpc.RpcResponse;
import org.rstudio.studio.client.application.events.*;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidServerRequestCallback;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;


class RemoteServerEventListener 
{
   /**
    * Stores the context needed to complete an async request.
    */
   static class AsyncRequestInfo
   {
      AsyncRequestInfo(RpcRequest request,
                       RpcRequestCallback callback,
                       String sessionProcess)
      {
         this.request = request;
         this.callback = callback;
         this.sessionProcess = sessionProcess;
         this.sendCount = RpcRequest.getSendCount();
      }

      public final RpcRequest request;
      public final RpcRequestCallback callback;

      // the session process that is to send the result (null if it did not
      // name itself), and how many requests had been sent when it said so
      public final String sessionProcess;
      public final int sendCount;
   }

   public RemoteServerEventListener(RemoteServer server,
                                    ClientEventHandler externalEventHandler)
   {
      server_ = server;
      externalEventHandler_ = externalEventHandler;
      eventDispatcher_ = new ClientEventDispatcher(server_.getEventBus());
      lastEventId_ = -1;
      listenCount_ = 0;
      listenErrorCount_ = 0;
      isListening_ = false;
      sessionWasQuit_ = false;
      errorLogged_ = false;

      listenTimer_ = new Timer() {
         @Override
         public void run()
         {
            doListen();
         }
      };
      
      // we take the liberty of stopping ourselves if the window is on 
      // the verge of being closed. this allows us to prevent the scenario:
      //
      //  - window closes and the browser terminates the listener connection
      //  - onError is called when the connection is terminated -- this results
      //    in another call to listen() which starts a new connection
      //  - now we have a "leftover" connection still active with the server
      //    even after the user has left the page
      //
      // we can't use Window CloseEvent because this occurs *after* the 
      // connection is terminated and restarted in onError. we currently
      // don't handle the ClosingEvent elsewhere in the application so calling
      // stop() here is as good as calling it in CloseEvent. however, even
      // if we did handle ClosingEvent and show a prompt which resulted in
      // the window NOT closing this would still be OK as the event listener
      // would still be restarted as necessary by the call to ensureEvents
      // 
      // note that in the future if we need to make sure event listening
      // is preserved even in the close cancelled case described above
      // (e.g. for multi-user cases) then we would need to make sure there
      // is another way to restart the listener (perhaps a global timer
      // that checks for isListening every few seconds, or perhaps some
      // abstraction over addWindowClosingHandler that allows "undo" of 
      // things which were closed or shutdown during closing
      Window.addWindowClosingHandler(new ClosingHandler() {
         public void onWindowClosing(ClosingEvent event)
         {
            stop();
         }
      });
   }
     
   public void start()
   {      
      // start should never be called on a running event listener!
      // (need to protect against extra requests going to the server
      // and starving the browser of its 2 connections)
      if (isListening_)
         stop();
      
      // maintain flag indicating that we *should* be listening (allows us to
      // know when to restart in the case that we are unexpectedly cutoff)
      isListening_ = true;
      
      // reset listen count. this will allow us to delay listening on the
      // second listen (to prevent the "perpetual loading" problem)
      listenCount_ = 0;
      
      // reset our lastEventId to make sure we get all events which are 
      // currently pending on the server. note in the case of "restarting"
      // the event listener setting this to -1 could in theory cause us to
      // receive an event twice (because the reset to -1 causes us to never
      // confirm receipt of the event with the server). in practice this
      // would a) be very unlikely; b) not be that big of a deal; and c) is
      // judged preferable than doing something more complex in this code
      // which might avoid dupes but cause other bugs (such as missing events
      // from the server). note also that when we go multi-user we'll be 
      // revisiting this mechanism again so there will be an opportunity to 
      // eliminate this scenario then
      lastEventId_ = -1;
      
      // start listening
      listen();
   }
     
   public void stop()
   {
      listenTimer_.cancel();
      revivalTimer_.cancel();
      isListening_ = false;
      listenCount_ = 0;
      if (activeRequestCallback_ != null)
      {
         activeRequestCallback_.cancel();
         activeRequestCallback_ = null;
      }
      if (activeRequest_ != null)
      {
         activeRequest_.cancel();
         activeRequest_ = null;
      }
   }
   
   // ensure that we are actively listening for events (used to make 
   // sure that we restart listening when the session is about to resume
   // after a suspension)
   public void ensureListening(final int attempts)
   {
      // exit if we are now listening
      if (isListening_)
         return;
      
      // exit if we have already quit or been disconnected
      if (sessionWasQuit_ || server_.isDisconnected())
         return;
      
      // attempt to start the service
      start();
      
      // if appropriate, schedule another attempt in 250ms 
      final int attemptsRemaining = attempts - 1;
      if (attemptsRemaining > 0)
      {
         new Timer() { 
            public void run()
            {
               ensureListening(attemptsRemaining);
            } 
         }.schedule(250);
      }
   }
   
   // ensure that events are received during the next short time interval.
   // this not only starts listening if we aren't currently listening but
   // also ensures (via a Watchdog) that events are received (and if they
   // are not received restarts the event listener)
   public void ensureEvents()
   {  
     // if we aren't listening then start us up
     if (!isListening_)
     {
         start();
     } 
     
     // if we are listening then use the Watchdog to still make sure we 
     // receive the events even if it requires restarting
     else
     {     
        // NOTE: Watchdog is required to work around pathological cases
        // where the browser has terminated our request for events but
        // we have not been notified nor can we programmatically detect it.
        // we need a way to recover and this is it. we have observed this
        // behavior in webkit if: 
        //
        //   1) we do not use DeferredCommand/doListen (see below); and
        //
        //   2) the user navigates Back within a Frame 
        //
        // can only imagine that it could happen in other scenarios!
        watchdog_.schedule(kWatchdogIntervalMs);
     }
   }
   
   private void restart()
   {
      stop();
      start();
   }

   // schedule an attempt to revive a listener that stopped due to errors.
   // callers choose the delay: the non-UNAVAILABLE path uses quick (500ms)
   // retries while the error budget lasts and then falls back to the slow
   // (kRevivalIntervalMs) cadence, while the UNAVAILABLE path goes straight
   // to the slow cadence. without the slow cadence the listener could remain
   // permanently stopped after a session restart: the quick-retry budget is
   // typically exhausted while the session is still down, and the other
   // revival paths (ensureListening on RPC sends, ensureEvents on responses
   // reporting pending events) only run when the client is actively making
   // requests, leaving an idle client deaf to events until the user's next
   // action. the timer is cancelled by stop(), so deliberate stops (e.g.
   // hidden multi-session tabs, window close) are not overridden.
   private void scheduleRevival(int delayMs)
   {
      revivalTimer_.schedule(delayMs);
   }
   
   private void listen()
   {
      // bounce listen to ensure it is never added to the browser's internal 
      // list of requests bound to the current page load. being on this list
      // (at least in webkit, perhaps in others) results in at least 2 and 
      // perhaps other problems:
      //
      //  1) perpetual "Loading..." indicator displayed to user (user can
      //     also then "cancel" the event request!); and
      //
      //  2) termination of the request without warning by the browser when
      //     the user hits the Back button within a frame hosted on the page
      //     (note in this case we get no error so think the request is still
      //     running -- see Watchdog for workaround to this general class of 
      //     issues)
      
      // determine bounce ms (do a bigger bounce for the second listen
      // request as this is the one which gets us stuck in "perpetual loading")
      int bounceMs = 1;
      if (++listenCount_ == 2)
         bounceMs = kSecondListenBounceMs;

      listenTimer_.schedule(bounceMs);
   }
   
   private void doListen()
   {  
      // abort if we are no longer running
      if (!isListening_)
         return;
          
      // setup request callback (save reference for cancellation)
      activeRequestCallback_ = new ServerRequestCallback<JsArray<ClientEvent>>() 
      {
         @Override
         public void onResponseReceived(JsArray<ClientEvent> events)
         {
            // keep watchdog appraised of successful receipt of events
            watchdog_.cancel();

            // a successful poll ends any error streak; reset the error
            // count so the next incident gets the full quick-retry budget
            // (rather than consuming a single budget over the lifetime of
            // the page), and re-arm the error breadcrumb so the next
            // incident is logged once
            listenErrorCount_ = 0;
            errorLogged_ = false;

            // if we were cancelled (such as if we called stop), do not attempt to process the events
            // and do not attempt to start listening again (until an explicit call to start is made)
            if (cancelled())
               return;
            
            try
            {
               // only process events if we are still listening
               if (isListening_ && (events != null))
               {
                  for (int i=0; i<events.length(); i++)
                  {
                     // we can stop listening in the middle of dispatching
                     // events (e.g. if we dispatch a Suicide event) so we 
                     // need to check the listening_ flag before each event
                     // is dispatched
                     if (!isListening_)
                        return;
                     
                     // dispatch event
                     ClientEvent event = events.get(i);
                     dispatchEvent(event);
                     lastEventId_ = event.getId();
                  }   
               }
            }
            // catch all here to make sure that in all cases we call
            // listen() again after processing
            catch(Throwable e)
            {
               GWT.log("ERROR: Processing client events", e);
            }
            
            // listen for more events
            listen();
         }
         
         @Override
         public void onError(ServerError error)
         {
            // stop listening for events
            stop();

            // leave a single breadcrumb the first time the listener stops
            // due to errors (the flag is cleared once a poll succeeds again)
            // so event-delivery gaps are diagnosable without flooding the
            // console on every revival attempt while the failure persists
            if (!errorLogged_)
            {
               Debug.log("Event listener stopped due to error (code=" +
                         error.getCode() + ", attempt=" + listenErrorCount_ +
                         "); scheduling revival");
               errorLogged_ = true;
            }

            // if this was server unavailable then signal event, schedule
            // a revival attempt, and return
            if (error.getCode() == ServerError.UNAVAILABLE)
            {
               ServerUnavailableEvent event = new ServerUnavailableEvent();
               server_.getEventBus().fireEvent(event);
               scheduleRevival(kRevivalIntervalMs);
               return;
            }

            // pace restart attempts: quick (500ms) retries while the error
            // budget lasts, then fall back to the slow revival cadence. we do
            // this because unthrottled restart attempts could result in our
            // server getting hammered with requests. note that the listener
            // is no longer left permanently stopped once the budget is spent
            // (scheduleRevival keeps probing at the slow cadence), so the cap
            // now only paces the quick retries rather than bounding the total
            // number of attempts. the budget is refreshed when a poll succeeds
            // (see onResponseReceived), not here, so a prolonged outage stays
            // in the slow cadence instead of cycling back into quick bursts.
            if (listenErrorCount_++ <= 5)
            {
               scheduleRevival(500);
            }
            else
            {
               scheduleRevival(kRevivalIntervalMs);
            }
         }
      };
      
      // retry handler (restart listener)
      RetryHandler retryHandler = new RetryHandler() {

         public void onRetry()
         {
            // need to do a full restart to ensure that the existing
            // activeRequest_ and activeRequestCallback_ are cleaned up
            // and all state is reset correctly
            restart();
         }

         public void onModifiedRetry(RpcRequest modifiedRequest)
         {
            restart();
         }
         
         public void onError(RpcError error)
         {
            // error while attempting to recover the get_events request. stop
            // listening rather than restarting immediately -- an immediate
            // restart would risk hitting the same error over and over again.
            // instead schedule a slow-cadence revival so an idle client is
            // not left permanently deaf to events (the #18340 symptom), and
            // leave a single breadcrumb so the gap is diagnosable.
            stop();
            if (!errorLogged_)
            {
               Debug.log("Event listener recovery failed (code=" +
                         error.getCode() + "); scheduling revival");
               errorLogged_ = true;
            }
            scheduleRevival(kRevivalIntervalMs);
         }
      };
      
      // bump the watchdog timer if it's running
      if (watchdog_.isRunning())
         watchdog_.schedule(kWatchdogIntervalMs);
      
      // send request
      activeRequest_ = server_.getEvents(lastEventId_, 
                                         activeRequestCallback_,
                                         retryHandler);                             
   }
   
   
   private void dispatchEvent(ClientEvent event)
   {
      // do some special handling before calling the standard dispatcher
      String type = event.getType();
      
      // we handle async completions directly
      if (type == ClientEvent.AsyncCompletion)
      {
         AsyncCompletion completion = event.getData();
         String handle = completion.getHandle();
         AsyncRequestInfo req = asyncRequests_.remove(handle);
         if (req != null)
         {
            req.callback.onResponseReceived(req.request,
                                            completion.getResponse());
         }
         else
         {
            // We haven't seen this request yet. Store it for later,
            // maybe it's just taking a long time for the request
            // to complete.
            asyncResponses_.put(handle, completion.getResponse());
         }
      }
      else
      {
         // if there is a quit event then we set an internal flag to avoid 
         // ensureListening/ensureEvents calls trying to spark the event 
         // stream back up after the user has quit
         if (type == ClientEvent.Quit)
            sessionWasQuit_ = true;
        
         // perform standard handling
         eventDispatcher_.enqueEvent(event);
         
         // allow any external handler registered to see the event
         if (externalEventHandler_ != null)
            externalEventHandler_.onClientEvent(event);
      }
      
   }
 
   // NOTE: the design of the Watchdog likely results in more restarts of
   // the event service than is optimal. when an rpc call reports that 
   // events are pending and the Watchdog is invoked it is very likely
   // that the events have already been delivered in response to the
   // previous poll. In this case the Watchdog "misses" those events which
   // were already delivered and subsequently assumes that the service
   // needs to be restarted
   
   private class Watchdog extends Timer
   {  
      @Override
      public void run()
      {
         try
         {
            // ensure that the workbench wasn't closed while we
            // were waiting for the timer to run
            if (!sessionWasQuit_)
               restart();
         }
         catch(Throwable e)
         {
            GWT.log("Error restarting event source", e);
         }
      }
   }

   public void registerAsyncHandle(String asyncHandle,
                                   String sessionProcess,
                                   RpcRequest request,
                                   RpcRequestCallback callback)
   {
      RpcResponse response = asyncResponses_.remove(asyncHandle);
      if (response == null)
      {
         // We don't have the response for this request--this is
         // the normal case.
         asyncRequests_.put(asyncHandle,
                            new AsyncRequestInfo(request, callback, sessionProcess));
      }
      else
      {
         // We already have the response--the request must've taken
         // a long time to return.
         callback.onResponseReceived(request, response);
      }
   }

   /**
    * Note which session process sent the response to a request. A session
    * that restarts is a new process, and the async results the old one had
    * not sent (or that we had not collected) are gone with it: the requests
    * waiting for them fail here, as a request on its own connection does
    * when the session exits. Otherwise neither of their callbacks would ever
    * run (#20103).
    *
    * Responses can overtake each other on their way here, so the one that
    * came last says nothing about which process is running. What does: a
    * session is one process at a time, so a process that answers a request
    * we sent after another gave us a handle has replaced that other.
    */
   public void onSessionProcess(String sessionProcess, RpcRequest request)
   {
      // take them all out first: a callback can send a request of its own
      ArrayList<AsyncRequestInfo> orphaned = new ArrayList<>();
      Iterator<AsyncRequestInfo> it = asyncRequests_.values().iterator();
      while (it.hasNext())
      {
         AsyncRequestInfo req = it.next();
         if (req.sessionProcess != null &&
             !req.sessionProcess.equals(sessionProcess) &&
             req.sendCount < request.getSendOrder())
         {
            orphaned.add(req);
            it.remove();
         }
      }

      for (AsyncRequestInfo req : orphaned)
         failAsyncRequest(req.request, req.callback);

      // When the process that answers changes, a handle can be left that the
      // response at hand did not settle: one that came late from the process
      // replaced, say. Whichever process answers a request sent now does.
      boolean changed = sessionProcess_ != null && !sessionProcess.equals(sessionProcess_);
      sessionProcess_ = sessionProcess;
      if (changed)
      {
         // deferred: the response at hand may be about to leave us a handle
         Scheduler.get().scheduleDeferred(() ->
         {
            if (!asyncRequests_.isEmpty())
               server_.ping(new VoidServerRequestCallback());
         });
      }
   }

   private void failAsyncRequest(RpcRequest request, RpcRequestCallback callback)
   {
      Debug.log("Failing '" + request.getMethod() + "': the session that " +
                "was to send its result has been replaced");

      try
      {
         callback.onError(request, request.createNoResponseError());
      }
      catch (Exception e)
      {
         // report it as if it had not been caught, and carry on: the other
         // requests still have to fail, and our caller has a response to handle
         Debug.logException(e);

         GWT.UncaughtExceptionHandler handler = GWT.getUncaughtExceptionHandler();
         if (handler != null)
            handler.onUncaughtException(e);
      }
   }

   private final RemoteServer server_;
   
   // note: kSecondListenDelayMs must be less than kWatchdogIntervalMs
   // (by a reasonable margin) to void the watchdog getting involved 
   // unnecessarily during a listen delay
   private final int kWatchdogIntervalMs = 2000;
   private final int kSecondListenBounceMs = 250;
   private final int kRevivalIntervalMs = 5000;
   private Timer listenTimer_;

   private final Timer revivalTimer_ = new Timer() {
      @Override
      public void run()
      {
         // only revive if we haven't been started by some other means
         // (e.g. ensureListening) and reviving still makes sense. the
         // breadcrumb for this attempt was already logged once when the
         // listener stopped (see onError), so we don't log on every tick.
         if (!isListening_ && !sessionWasQuit_ && !server_.isDisconnected())
         {
            start();
         }
      }
   };
       
   private boolean isListening_;
   private int lastEventId_;
   private int listenCount_;
   private int listenErrorCount_;
   private boolean sessionWasQuit_;
   private boolean errorLogged_;
   
   private RpcRequest activeRequest_;
   private ServerRequestCallback<JsArray<ClientEvent>> activeRequestCallback_;

   private final ClientEventDispatcher eventDispatcher_;
   
   private final ClientEventHandler externalEventHandler_;
     
   private Watchdog watchdog_ = new Watchdog();

   // Stores async requests that expect to be completed later, oldest first.
   private final LinkedHashMap<String, AsyncRequestInfo> asyncRequests_ = new LinkedHashMap<>();

   // The session process that last named itself in a response.
   private String sessionProcess_;

   // Stores any async responses that didn't have matching requests at the
   // time they were received. This is to deal with any race conditions where
   // the completion occurs before we even finished making the request.
   private final HashMap<String, RpcResponse> asyncResponses_ = new HashMap<>();
}
