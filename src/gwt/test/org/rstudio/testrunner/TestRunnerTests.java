/*
 * TestRunnerTests.java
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

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import javax.xml.parsers.DocumentBuilderFactory;

import org.junit.Assert;
import org.junit.Assume;
import org.junit.BeforeClass;
import org.junit.Ignore;
import org.junit.Test;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import junit.framework.TestCase;

/**
 * Runs TestRunner as Ant does, in its own process, as it ends by exiting.
 */
public class TestRunnerTests extends TestCase
{
   public static class PassingFixture
   {
      @Test
      public void passes()
      {
      }
   }

   public static class MixedFixture
   {
      @Test
      public void passes()
      {
      }

      @Test
      public void fails()
      {
         Assert.fail("expected <a> & \"b\"");
      }

      @Ignore
      @Test
      public void ignored()
      {
      }

      @Test
      public void assumes()
      {
         Assume.assumeTrue(false);
      }
   }

   public static class BrokenSetupFixture
   {
      @BeforeClass
      public static void setUp()
      {
         throw new IllegalStateException("broken setup");
      }

      @Test
      public void neverRuns()
      {
      }
   }

   public void testSucceedsWhenTestsPass() throws Exception
   {
      assertEquals(0, run(PassingFixture.class, true));
      assertEquals(Map.of("passes", "passed"), outcomes());
   }

   public void testReportsEachOutcome() throws Exception
   {
      assertEquals(1, run(MixedFixture.class, true));
      assertEquals(
         Map.of("passes", "passed", "fails", "failure", "ignored", "skipped", "assumes", "skipped"),
         outcomes());

      Element failure = (Element) elements("failure").item(0);
      assertEquals("expected <a> & \"b\"", failure.getAttribute("message"));
      assertTrue(failure.getTextContent().contains("MixedFixture.fails"));
   }

   public void testReportsClassThatFailsBeforeItsTests() throws Exception
   {
      assertEquals(1, run(BrokenSetupFixture.class, true));
      assertEquals(Map.of("(class)", "failure"), outcomes());
   }

   public void testReportsOnlyWhenAsked() throws Exception
   {
      assertEquals(0, run(PassingFixture.class, false));
      assertEquals(1, run(MixedFixture.class, false));
      assertFalse(Files.exists(report_));
   }

   @Override
   protected void setUp() throws Exception
   {
      dir_ = Files.createTempDirectory("test-runner-tests");
      report_ = dir_.resolve("report.xml");
   }

   @Override
   protected void tearDown() throws Exception
   {
      Files.deleteIfExists(report_);
      Files.delete(dir_);
   }

   private int run(Class<?> fixture, boolean report) throws Exception
   {
      List<String> command = new ArrayList<>();
      command.add(Path.of(System.getProperty("java.home"), "bin", "java").toString());
      command.add("-cp");
      command.add(System.getProperty("java.class.path"));
      command.add("-Dtest.report=" + (report ? report_ : ""));
      command.add(TestRunner.class.getName());
      command.add(fixture.getName());

      return new ProcessBuilder(command)
         .redirectErrorStream(true)
         .redirectOutput(ProcessBuilder.Redirect.DISCARD)
         .start()
         .waitFor();
   }

   private Map<String, String> outcomes() throws Exception
   {
      Map<String, String> outcomes = new TreeMap<>();

      NodeList tests = elements("testcase");
      for (int i = 0; i < tests.getLength(); i++)
      {
         Element test = (Element) tests.item(i);
         NodeList children = test.getElementsByTagName("*");
         String outcome = children.getLength() == 0 ? "passed" : children.item(0).getNodeName();
         outcomes.put(test.getAttribute("name"), outcome);
      }

      return outcomes;
   }

   private NodeList elements(String name) throws Exception
   {
      DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
      factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
      return factory.newDocumentBuilder().parse(report_.toFile()).getElementsByTagName(name);
   }

   private Path dir_;
   private Path report_;
}
