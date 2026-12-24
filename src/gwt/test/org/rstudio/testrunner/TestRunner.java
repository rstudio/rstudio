/*
 * TestRunner.java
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

import java.nio.file.Path;

import org.junit.internal.RealSystem;
import org.junit.runner.JUnitCore;
import org.junit.runner.Result;

/**
 * Runs the named test classes as JUnitCore's own main() does, and also writes
 * the results to the file named by the test.report property, if any.
 *
 * Lives outside the 'client' packages because it's plain Java: GWT would try to
 * compile it to JavaScript there.
 */
public class TestRunner
{
   public static void main(String[] args)
   {
      JUnitCore core = new JUnitCore();

      String report = System.getProperty("test.report", "");
      if (!report.isEmpty())
         core.addListener(new JUnitXmlListener(Path.of(report)));

      Result result = core.runMain(new RealSystem(), args);
      System.exit(result.wasSuccessful() ? 0 : 1);
   }
}
