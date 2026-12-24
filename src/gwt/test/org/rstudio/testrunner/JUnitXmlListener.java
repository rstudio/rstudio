/*
 * JUnitXmlListener.java
 *
 * Copyright (C) 2026 by Posit Software, PBC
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
package org.rstudio.testrunner;

import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import javax.xml.stream.XMLOutputFactory;
import javax.xml.stream.XMLStreamException;
import javax.xml.stream.XMLStreamWriter;

import org.junit.runner.Description;
import org.junit.runner.Result;
import org.junit.runner.notification.Failure;
import org.junit.runner.notification.RunListener;

/**
 * Writes a run's results as JUnit XML once it finishes.
 */
public class JUnitXmlListener extends RunListener
{
   public JUnitXmlListener(Path file)
   {
      file_ = file;
   }

   @Override
   public void testStarted(Description description)
   {
      testCase(description).startNanos = System.nanoTime();
   }

   @Override
   public void testFinished(Description description)
   {
      TestCase test = testCase(description);
      test.seconds = (System.nanoTime() - test.startNanos) / 1e9;
   }

   // Also called for a class that fails outside any test, whose description
   // was never started.
   @Override
   public void testFailure(Failure failure)
   {
      testCase(failure.getDescription()).failures.add(failure);
   }

   @Override
   public void testAssumptionFailure(Failure failure)
   {
      testCase(failure.getDescription()).skipped = true;
   }

   @Override
   public void testIgnored(Description description)
   {
      testCase(description).skipped = true;
   }

   @Override
   public void testRunFinished(Result result) throws Exception
   {
      Files.createDirectories(file_.toAbsolutePath().getParent());
      try (OutputStream stream = Files.newOutputStream(file_))
      {
         // the JDK's own implementation, whatever else is on the class path
         XMLStreamWriter xml = XMLOutputFactory.newDefaultFactory().createXMLStreamWriter(stream, "UTF-8");
         xml.writeStartDocument("UTF-8", "1.0");
         xml.writeStartElement("testsuites");
         xml.writeStartElement("testsuite");
         xml.writeAttribute("name", "gwt");

         for (Map.Entry<Description, TestCase> entry : testCases_.entrySet())
            writeTestCase(xml, entry.getKey(), entry.getValue());

         xml.writeEndElement();
         xml.writeEndElement();
         xml.writeEndDocument();
         xml.close();
      }
   }

   private void writeTestCase(XMLStreamWriter xml, Description description, TestCase test)
      throws XMLStreamException
   {
      String method = description.getMethodName();

      xml.writeStartElement("testcase");
      xml.writeAttribute("classname", description.getClassName());
      xml.writeAttribute("name", method == null ? "(class)" : method);
      xml.writeAttribute("time", String.valueOf(test.seconds));

      for (Failure failure : test.failures)
      {
         xml.writeStartElement("failure");
         xml.writeAttribute("message", String.valueOf(failure.getMessage()));
         xml.writeCharacters(failure.getTrace());
         xml.writeEndElement();
      }

      if (test.skipped)
         xml.writeEmptyElement("skipped");

      xml.writeEndElement();
   }

   private TestCase testCase(Description description)
   {
      return testCases_.computeIfAbsent(description, key -> new TestCase());
   }

   private static class TestCase
   {
      long startNanos;
      double seconds;
      boolean skipped;
      final List<Failure> failures = new ArrayList<>();
   }

   private final Path file_;
   private final Map<Description, TestCase> testCases_ = new LinkedHashMap<>();
}
