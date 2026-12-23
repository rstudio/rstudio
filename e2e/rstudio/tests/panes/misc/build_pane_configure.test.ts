import { test, expect } from '@fixtures/rstudio.fixture';
import { ConsolePaneActions } from '@actions/console_pane.actions';
import { YES_BTN, CONFIRM_BTN, CANCEL_BTN, NO_BTN } from '@pages/modals.page';
import { OPTIONS_OK } from '@pages/global_options.page';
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
// Matched by CSS and not by role: while an error is shown over the dialog it
// is aria-hidden, and a role locator would report it as gone.
const PROJECT_OPTIONS_DIALOG = 'div.gwt-DialogBox[aria-label="Project Options"]';
const BUILD_MORE_MENU = '#rstudio_build_more_menubutton';
const MAKE_TARGET_DIALOG = 'div.gwt-DialogBox[aria-label="Make Target"]';
const MAKE_TARGET_FIELD = '#rstudio_make_target';
const MAKE_TARGET_SUGGESTIONS = '#rstudio_make_target_suggestions option';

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

check: all
	@echo "checked greeting.txt"

install: all
	@echo "installed greeting.txt"

docs:
	@echo "wrote docs for $(AUDIENCE)"

clean:
	rm -f greeting.txt
`;

const R_HOME_MAKEFILE = String.raw`all:
	@echo "R_HOME=[$$R_HOME]"

test:
	@echo "tested the sources"

check:
	@echo "checked the sources"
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

    // A modal dialog focuses its first control, the arguments here, 100ms
    // after it shows (ModalDialogBase.showModal). A fill types into whatever
    // has the focus, so one under way just then puts the build directory in
    // the arguments.
    await expect(dialog.locator(CONFIGURE_ARGS_FIELD)).toBeFocused();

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

    // Project Options saves the build options without the configure
    // settings, which it does not show: the save has to succeed, and leave
    // them as they are.
    const projectOptions = page.locator(PROJECT_OPTIONS_DIALOG);
    await executeCommand(page, 'projectOptions');
    await expect(projectOptions).toBeVisible();
    await projectOptions.locator(OPTIONS_OK).click();
    await expect(projectOptions).toBeHidden();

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

    // Test runs the target of the makefile which runs the tests: with no
    // "test" target, that is "check".
    await executeCommand(page, 'testPackage');
    await expect(buildOutput).toContainText(/==> make -C \.\.\/confproj-build check\s/, { timeout: 30000 });
    await expect(buildOutput).toContainText('checked greeting.txt');
    await expect(buildOutput).toContainText('Tests completed');

    await executeCommand(page, 'makeInstall');
    await expect(buildOutput).toContainText(/==> make -C \.\.\/confproj-build install\s/, { timeout: 30000 });
    await expect(buildOutput).toContainText('installed greeting.txt');
    await expect(buildOutput).toContainText('Install completed');

    // Make Target suggests the targets of the makefile, and not the files
    // it builds.
    const targetDialog = page.locator(MAKE_TARGET_DIALOG);
    const suggestions = targetDialog.locator(MAKE_TARGET_SUGGESTIONS);
    await executeCommand(page, 'makeTarget');
    await expect(targetDialog).toBeVisible();
    expect(
      await suggestions.evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
    ).toEqual(['all', 'check', 'install', 'docs', 'clean']);

    // What is typed goes to make as it is, so it can also set variables.
    await expect(targetDialog.locator(CONFIRM_BTN)).toBeDisabled();
    await targetDialog.locator(MAKE_TARGET_FIELD).fill('docs AUDIENCE=everyone');
    await targetDialog.locator(CONFIRM_BTN).click();
    await expect(buildOutput).toContainText(/==> make -C \.\.\/confproj-build docs AUDIENCE=everyone\s/, {
      timeout: 30000,
    });
    await expect(buildOutput).toContainText('wrote docs for everyone');
    await expect(buildOutput).toContainText('make docs AUDIENCE=everyone completed');

    await executeCommand(page, 'cleanAll');
    await expect(buildOutput).toContainText(/==> make -C \.\.\/confproj-build clean\s/, { timeout: 30000 });
    await expect(buildOutput).toContainText('Clean completed');

    // The target can be made again from the Build pane's More menu, and is
    // the first of the suggestions the next time.
    await page.locator(BUILD_MORE_MENU).click();
    await page.getByRole('menuitem', { name: 'make docs AUDIENCE=everyone' }).click();
    await expect(buildOutput).toContainText('wrote docs for everyone', { timeout: 30000 });
    await expect(buildOutput).toContainText('make docs AUDIENCE=everyone completed');

    await executeCommand(page, 'makeTarget');
    await expect(targetDialog).toBeVisible();
    await expect(suggestions.first()).toHaveAttribute('value', 'docs AUDIENCE=everyone');
    await targetDialog.locator(CANCEL_BTN).click();
    await expect(targetDialog).toBeHidden();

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

    // A makefile with a "test" target is tested with it, whatever else
    // it has.
    await executeCommand(page, 'testPackage');
    await expect(page.locator(BUILD_OUTPUT)).toContainText(/==> make test\s/, { timeout: 30000 });
    await expect(page.locator(BUILD_OUTPUT)).toContainText('tested the sources');
    await expect(page.locator(BUILD_OUTPUT)).toContainText('Tests completed');
  });
});
