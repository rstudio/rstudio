import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { YES_BTN, CONFIRM_BTN, NO_BTN } from '@pages/modals.page';
import { useSuiteSandbox } from '@utils/sandbox';
import { rPathLiteral } from '@utils/r';
import { executeCommand, openProject } from '@utils/commands';
import { closeProjectIfOpen } from '@utils/project';
import { seedSandboxFile } from '@utils/files';

const BUILD_TAB = '#rstudio_workbench_tab_build';
const BUILD_OUTPUT = '#rstudio_workbench_panel_build .ace_editor';
const BUILD_DIR_FIELD = '#rstudio_tbb_text_configure_build_dir';
const CONFIGURE_ARGS_FIELD = '#rstudio_configure_build_args';
const CONFIGURE_DIALOG = 'div.gwt-DialogBox[aria-label="Run Configure"]';

// A stand-in for an autoconf configure script: it generates the Makefile
// from Makefile.in in the directory it is run from, which need not be the
// source directory.
const CONFIGURE = String.raw`#!/bin/sh
srcdir=$(cd "$(dirname "$0")" && pwd)
greeting=hello
for arg in "$@"; do
   case "$arg" in
      --with-greeting=*) greeting=${'$'}{arg#--with-greeting=} ;;
   esac
done
sed -e "s|@srcdir@|$srcdir|g" -e "s|@greeting@|$greeting|g" "$srcdir/Makefile.in" > Makefile
echo "config.status: creating Makefile"
`;

const MAKEFILE_IN = String.raw`VPATH = @srcdir@

all: greeting.txt

greeting.txt: greeting.in
	sed -e "s|GREETING|@greeting@|" $< > $@
	@echo "built greeting.txt"
	@echo "R_HOME=[$$R_HOME]"

clean:
	rm -f greeting.txt
`;

const R_HOME_MAKEFILE = String.raw`all:
	@echo "R_HOME=[$$R_HOME]"
`;

const RPROJ = `Version: 1.0

RestoreWorkspace: Default
SaveWorkspace: Default
`;

// configure scripts are not run on Windows, where a project that has one
// (R itself, for instance) is built some other way
test.describe('Build pane for a Makefile project', () => {
  test.skip(process.platform === 'win32', 'configure projects are not inferred on Windows');

  const sandbox = useSuiteSandbox();

  test.afterAll(async ({ rstudioPage: page }) => {
    await closeProjectIfOpen(page);
  });

  test('infers a Makefile build, runs configure out of tree, then builds', async ({ rstudioPage: page }) => {
    test.setTimeout(180000);

    const consoleActions = new ConsolePaneActions(page);
    const projectDir = `${sandbox.dir.replace(/\\/g, '/')}/confproj`;
    const projectFile = `${projectDir}/confproj.Rproj`;
    const buildDir = `${projectDir}-build`;

    await seedSandboxFile(page, projectDir, 'configure', CONFIGURE);
    await seedSandboxFile(page, projectDir, 'Makefile.in', MAKEFILE_IN);
    await seedSandboxFile(page, projectDir, 'greeting.in', 'GREETING\n');
    await seedSandboxFile(page, projectDir, 'confproj.Rproj', RPROJ);
    await consoleActions.executeInConsole(
      `Sys.chmod(${rPathLiteral(`${projectDir}/configure`)}, "0755")`,
    );

    await openProject(page, projectFile);

    // The project has no Makefile yet, but it is still a Makefile project.
    await expect(page.locator(BUILD_TAB)).toBeVisible();

    // Building before configure has run offers to run it.
    await executeCommand(page, 'buildAll');
    await expect(page.locator(YES_BTN)).toBeVisible();
    await page.locator(YES_BTN).click();

    const dialog = page.locator(CONFIGURE_DIALOG);
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(BUILD_DIR_FIELD)).toHaveValue(/confproj$/);

    await dialog.locator(BUILD_DIR_FIELD).fill(buildDir);
    await dialog.locator(CONFIGURE_ARGS_FIELD).fill('--with-greeting=bonjour');
    await dialog.locator(CONFIRM_BTN).click();

    const buildOutput = page.locator(BUILD_OUTPUT);
    await expect(buildOutput).toContainText('--with-greeting=bonjour', { timeout: 30000 });
    await expect(buildOutput).toContainText(/Build directory: \.\.\/confproj-build\s/);
    await expect(buildOutput).toContainText('Configure completed', { timeout: 30000 });

    // Now that the build directory has a Makefile, Build runs make there.
    await executeCommand(page, 'buildAll');
    await expect(buildOutput).toContainText('built greeting.txt', { timeout: 30000 });

    // The output names the command that ran, and says when it has finished.
    // An out-of-tree build also says where it is building, relative to
    // the project.
    await expect(buildOutput).toContainText(/==> make -C \.\.\/confproj-build\s/);
    await expect(buildOutput).toContainText('Build completed');

    // A makefile may rely on R_HOME to find the session's R.
    await expect(buildOutput).toContainText(/R_HOME=\[.+\]/);
    expect(
      await consoleActions.evalRString(`readLines(${rPathLiteral(`${buildDir}/greeting.txt`)})`),
    ).toBe('bonjour');

    // The dialog remembers its settings, and a configured directory can be
    // kept as it is rather than configured again.
    await executeCommand(page, 'configureBuild');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(BUILD_DIR_FIELD)).toHaveValue(/confproj-build$/);
    await expect(dialog.locator(CONFIGURE_ARGS_FIELD)).toHaveValue('--with-greeting=bonjour');
    await dialog.locator(CONFIRM_BTN).click();
    await expect(page.locator(NO_BTN)).toHaveText('Use Existing');
    await page.locator(NO_BTN).click();
    await expect(page.locator(NO_BTN)).toBeHidden();

    await executeCommand(page, 'cleanAll');
    await expect(buildOutput).toContainText(/==> make -C \.\.\/confproj-build clean\s/, { timeout: 30000 });
    await expect(buildOutput).toContainText('Clean completed');

    // The inferred build type stays out of the project file.
    expect(
      await consoleActions.evalRLogical(`any(grepl("BuildType", readLines(${rPathLiteral(projectFile)})))`),
    ).toBe(false);
  });

  test('builds the R sources without the session R_HOME', async ({ rstudioPage: page }) => {
    test.setTimeout(120000);

    const projectDir = `${sandbox.dir.replace(/\\/g, '/')}/rsources`;

    // The R it builds would warn, each time it starts, about an R_HOME
    // naming the session's R. The launcher template marks the R sources.
    await seedSandboxFile(page, projectDir, 'src/scripts/R.sh.in', '#!/bin/sh\n');
    await seedSandboxFile(page, projectDir, 'Makefile', R_HOME_MAKEFILE);
    await seedSandboxFile(page, projectDir, 'rsources.Rproj', RPROJ);

    await openProject(page, `${projectDir}/rsources.Rproj`);
    await expect(page.locator(BUILD_TAB)).toBeVisible();

    await executeCommand(page, 'buildAll');
    await expect(page.locator(BUILD_OUTPUT)).toContainText('R_HOME=[]', { timeout: 30000 });

    // A build in the project's own directory has no need to name it.
    await expect(page.locator(BUILD_OUTPUT)).toContainText('Build completed');
    await expect(page.locator(BUILD_OUTPUT)).not.toContainText('make -C');
  });
});
