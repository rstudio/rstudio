/*
 * ApplicationInterrupt.java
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

package org.rstudio.studio.client.application;

import java.util.List;

import org.rstudio.core.client.Debug;
import org.rstudio.core.client.command.CommandBinder;
import org.rstudio.core.client.command.Handler;
import org.rstudio.core.client.widget.MessageDialog;
import org.rstudio.core.client.widget.ProgressIndicator;
import org.rstudio.core.client.widget.ProgressOperation;
import org.rstudio.studio.client.application.events.EventBus;
import org.rstudio.studio.client.application.events.InterruptStatusEvent;
import org.rstudio.studio.client.application.events.ReloadEvent;
import org.rstudio.studio.client.application.model.ApplicationServerOperations;
import org.rstudio.studio.client.common.GlobalDisplay;
import org.rstudio.studio.client.common.debugging.ErrorManager;
import org.rstudio.studio.client.projects.Projects;
import org.rstudio.studio.client.server.ServerError;
import org.rstudio.studio.client.server.ServerRequestCallback;
import org.rstudio.studio.client.server.VoidResponse;
import org.rstudio.studio.client.server.VoidServerRequestCallback;
import org.rstudio.studio.client.workbench.WorkbenchContext;
import org.rstudio.studio.client.workbench.commands.Commands;
import org.rstudio.studio.client.workbench.views.console.events.ConsoleBusyEvent;
import org.rstudio.studio.client.workbench.views.console.events.ConsolePromptEvent;
import org.rstudio.studio.client.workbench.views.source.editors.text.rmd.NotebookQueueState;

import com.google.gwt.core.client.GWT;
import com.google.gwt.user.client.Timer;
import com.google.inject.Inject;
import com.google.inject.Provider;
import com.google.inject.Singleton;

@Singleton
public class ApplicationInterrupt implements ConsoleBusyEvent.Handler

{
   public interface Binder extends CommandBinder<Commands, ApplicationInterrupt> {}
   
   public interface InterruptHandler
   {
      public void onInterruptFinished();
   }
   
   @Inject
   public ApplicationInterrupt(GlobalDisplay globalDisplay,
                               EventBus eventBus,
                               ApplicationServerOperations server,
                               Provider<WorkbenchContext> pWorkbenchContext,
                               Commands commands,
                               Binder binder,
                               ErrorManager errorManager)
   {
      // save references
      globalDisplay_ = globalDisplay;
      eventBus_ = eventBus;
      server_ = server;
      pWorkbenchContext_ = pWorkbenchContext;
      errorManager_ = errorManager;
      pendingInterruptHandler_ = null;

      eventBus_.addHandler(ConsoleBusyEvent.TYPE, this);

      // R stays busy at its prompt while a notebook feeds the console, as it does
      // if a chunk is run before R has acted on the interrupt of the last one. The
      // interrupt is done with all the same.
      eventBus_.addHandler(ConsolePromptEvent.TYPE, event ->
      {
         if (NotebookQueueState.anyQueuesExecuting())
            completeInterrupt();
      });

      // bind to commands
      binder.bind(commands, this);
   }
   
   public void interruptR(final InterruptHandler handler)
   {
      interruptRequestCounter_++;
      if (pendingInterruptHandler_ == null)
         pendingInterruptHandler_ = handler;

      if (interruptRequestCounter_ == 1)
      {
         interruptUnresponsiveTimer_ = new Timer() {
            @Override
            public void run()
            {
               showInterruptUnresponsiveDialog(); 
            }
         };
         interruptUnresponsiveTimer_.schedule(10000);
      }
      else if (interruptRequestCounter_ >= 3)
      {
         interruptUnresponsiveTimer_.cancel(); 
         showInterruptUnresponsiveDialog();
      }

      // (counted first, as R can be found to be at its prompt while handling this)
      unansweredRequests_++;
      eventBus_.fireEvent(new InterruptStatusEvent(
            InterruptStatusEvent.INTERRUPT_INITIATED));

      // Send this even if R has yet to act on an earlier interrupt, as that one may
      // never stop it: R code can catch an interrupt and carry on.
      server_.interrupt(new ServerRequestCallback<Boolean>()
      {
         @Override
         public void onResponseReceived(Boolean response)
         {
            unansweredRequests_--;
            onRequestAnswered();
         }

         @Override
         public void onError(ServerError error)
         {
            unansweredRequests_--;
            Debug.logError(error);

            // nothing was sent, so there's nothing to wait for
            if (interruptRequestCounter_ == 1)
               finishInterrupt();
            else
               onRequestAnswered();
         }
      });
   }

   public void interruptR(final InterruptHandler handler,
                          List<String> errorHandlerTypes,
                          String replacedWithHandlerType)
   {
      final String originalDebugType = errorManager_.getErrorHandlerType();
      
      if (!errorHandlerTypes.contains(originalDebugType))
      {
         interruptR(handler);
      }
      else
      {
         errorManager_.setDebugSessionHandlerType(
            replacedWithHandlerType,
            new ServerRequestCallback<VoidResponse>()
            {
               @Override
               public void onResponseReceived(VoidResponse v)
               {
                  interruptR(new InterruptHandler() {
                     @Override
                     public void onInterruptFinished()
                     {
                        errorManager_.setDebugSessionHandlerType(
                           originalDebugType,
                           new ServerRequestCallback<VoidResponse>()
                           {
                              @Override
                              public void onResponseReceived(VoidResponse v)
                              {
                                 handler.onInterruptFinished();
                              }
                            
                              @Override
                              public void onError(ServerError error)
                              {
                                 Debug.log(error.getMessage());
                              }
                           }
                        );
                     }
                  });
               }
             
               @Override
               public void onError(ServerError error)
               {
                  Debug.log(error.getMessage());
               }
            }
         );
      }
   }
   
   @Handler
   void onInterruptR()
   {  
      interruptR(null);
   }
   
   
   @Handler
   public void onTerminateR()
   {
      showTerminationDialog(
            TERMINATION_CONSEQUENCE_MSG +
            "\n\n" +
            constants_.terminateRMessage());
   }

   @Override
   public void onConsoleBusy(ConsoleBusyEvent event)
   {
      if (!event.isBusy())
         completeInterrupt();
   }

   // The session answers an interrupt request right away, so an answer doesn't mean
   // that R has stopped. If it's still running code, its next prompt will tell.
   private void onRequestAnswered()
   {
      if (!pWorkbenchContext_.get().isRunningCode())
         completeInterrupt();
   }

   private void completeInterrupt()
   {
      // A request that is still on its way to the session could interrupt what is
      // run next, by the handler for one, so wait for the answers to them all.
      if (interruptRequestCounter_ == 0 || unansweredRequests_ > 0)
         return;

      eventBus_.fireEvent(new InterruptStatusEvent(
            InterruptStatusEvent.INTERRUPT_COMPLETED));
      finishInterrupt();
   }
   
   private void showInterruptUnresponsiveDialog()
   {
      showTerminationDialog(
         constants_.terminationDialog(TERMINATION_CONSEQUENCE_MSG));
   }
   

   private void showTerminationDialog(String message)
   {  
      globalDisplay_.showYesNoMessage(
            MessageDialog.WARNING,
            constants_.terminateRCaption(),
            message,
            false, 
            new ProgressOperation() {
               
               @Override
               public void execute(ProgressIndicator indicator)
               {
                  DesktopFrameHelper.setPendingQuit(DesktopFrame.PENDING_QUIT_RESTART_AND_RELOAD, () ->
                  {
                     executeImpl(indicator);
                  });
               }
               
               private void executeImpl(ProgressIndicator indicator)
               {
                  // determine the next session project
                  String nextProj = pWorkbenchContext_.get().getActiveProjectFile();
                  if (nextProj == null)
                     nextProj = Projects.NONE;
                  
                  // force the abort
                  server_.abort(nextProj, new VoidServerRequestCallback(indicator) {
                     
                     @Override 
                     protected void onSuccess()
                     {
                        if (!Desktop.isDesktop())
                           eventBus_.fireEvent(new ReloadEvent());
                     }
                     
                     @Override
                     protected void onFailure()
                     {
                        DesktopFrameHelper.setPendingQuit(DesktopFrame.PENDING_QUIT_NONE, () -> {});
                     }
                     
                  }); 
               } 
               
            },
            new ProgressOperation() {

               @Override
               public void execute(ProgressIndicator indicator)
               {
                  indicator.onCompleted();    
               } 
            }, 
            false);   
   }
   
   private void finishInterrupt()
   {
      InterruptHandler handler = pendingInterruptHandler_;
      interruptRequestCounter_ = 0;
      interruptUnresponsiveTimer_.cancel(); 
      pendingInterruptHandler_ = null;
      if (handler != null)
      {
         handler.onInterruptFinished();
      }
   }
   
   // requests made since R last acted on an interrupt, and how many of them the
   // session has yet to answer
   private int interruptRequestCounter_ = 0;
   private int unansweredRequests_ = 0;
   private Timer interruptUnresponsiveTimer_ = null;
   private InterruptHandler pendingInterruptHandler_ = null;
   
   private final GlobalDisplay globalDisplay_;
   private final EventBus eventBus_;
   private final Provider<WorkbenchContext> pWorkbenchContext_;
   private final ApplicationServerOperations server_;
   private final ErrorManager errorManager_;
   private static final StudioClientApplicationConstants constants_ = GWT.create(StudioClientApplicationConstants.class);
   private final static String TERMINATION_CONSEQUENCE_MSG = constants_.terminationConsequenceMessage();
}
