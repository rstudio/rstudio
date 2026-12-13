## RStudio 2027.01.0 "Pleated Snowdrop" Release Notes

### New
- ([#19960](https://github.com/rstudio/rstudio/issues/19960)): Ctrl+2 (Move Focus to Console) pressed in a shell script now focuses the Terminal
- ([#19963](https://github.com/rstudio/rstudio/pull/19963)): The editor now supports CMake: `CMakeLists.txt` and `*.cmake` files open with syntax highlighting, automatic indentation, code folding and comment toggling, and the Source button of a `*.cmake` script (now Run Script) runs it with `cmake -P` in the Terminal.
- ([#19711](https://github.com/rstudio/rstudio/issues/19711)): Added Explain with Posit Assistant, which asks Posit Assistant to explain code, console output, an R error, or an object in the Environment pane. It is available from the Code menu, the Command Palette, a new button on the traceback shown with an error in the console or in chunk output, and the menu opened by right-clicking code in the source editor, output in the console, or an object in the Environment pane. In a browser, where the browser's own menu can't be added to, RStudio shows a menu of its own there with Cut, Copy, Paste and Select All; hold Shift while right-clicking for the browser's menu. The request is placed in the chat input, where it can be edited before it is sent.
- ([#20012](https://github.com/rstudio/rstudio/issues/20012)): RStudio now uses [rws](https://github.com/kevinushey/rws) to save and restore the R workspace when a session suspends or R restarts, and to transfer environments to and from background jobs. Suspending and resuming are faster, and objects that share memory (e.g. data frames derived from one another) are written and restored only once. Set `options(rstudio.rws.enabled = FALSE)` to use R's own format instead.

### Fixed
- ([#19893](https://github.com/rstudio/rstudio/issues/19893)): Fixed an issue where `$HOME`, `$USER` and `$HOSTNAME` in a configured XDG path (e.g. `XDG_DATA_HOME=/data/$USER`) were expanded incorrectly when the value contained a backslash or a `$`; for example, a user named `CORP\user` gave `/data/CORPSer`
- ([#19987](https://github.com/rstudio/rstudio/pull/19987)): RStudio Desktop now expands `$HOME`, `$USER` and `$HOSTNAME` in each entry of an `XDG_CONFIG_DIRS` search path, as the R session does. Previously the two could read `logging.conf` from different directories
- ([#19973](https://github.com/rstudio/rstudio/issues/19973)): RStudio no longer rewrites state files under a project's `.Rproj.user` directory that haven't changed. Previously, each change to the state of the UI (e.g. resizing a pane) saved all of it again, and each change to an open document saved its properties again, which made RStudio slow to respond when the project was on a network drive.
- ([#19791](https://github.com/rstudio/rstudio/issues/19791)): Fixed an issue where RStudio Desktop could show a blank window when software that filters local network traffic (such as an ad blocker, antivirus, or VPN) cut off the connection to the R session while the IDE was loading. RStudio now shows the "Cannot Connect to R" page instead, and that page's Retry link reloads the IDE.
- ([#19964](https://github.com/rstudio/rstudio/pull/19964)): Reloading the browser while R is busy no longer occasionally leaves RStudio on "R is taking longer to start than usual"
- ([#19988](https://github.com/rstudio/rstudio/pull/19988)): On iPhone and iPad, the RStudio Server sign-in page no longer zooms in when you tap the Username or Password field
- ([#19995](https://github.com/rstudio/rstudio/issues/19995)): Errors raised with rlang or cli, such as those from dplyr, are now shown in the console with Show Traceback, Rerun with Debug and Explain with Posit Assistant, as other errors are. Previously they were shown as plain text. This needs R 4.0 or later, and the Console's "Use extended display for" option set to include errors (the default)
- ([#20000](https://github.com/rstudio/rstudio/issues/20000)): An error raised with rlang or cli in an R Markdown chunk is now shown once, in its error box, both while the chunk runs and when the document is reopened. Previously its message was also shown as text above the box
- ([#19996](https://github.com/rstudio/rstudio/issues/19996)): The recent projects list in the Project menu now shows a project in a git worktree that has no display name set in Project Options as `<project> [<worktree>]`, as the project toolbar button does, rather than `<worktree> (<project>)`. Entries recorded by an earlier version change once the project is opened again.
- ([#19997](https://github.com/rstudio/rstudio/pull/19997)): Clearing a project's display name in Project Options now shows the project's default name (its folder name, or `<project> [<worktree>]` in a git worktree) on the project toolbar button and browser tab right away. Previously they kept the cleared name, or showed the folder name with its parent folder appended, until the project was reopened.

### Dependencies
- OpenSSL 3.5.10 (macOS and Windows)
- rig 0.11.1
- rws 0.1.0
- Copilot Language Server 1.577.0
- Node.js 24.23.0 (GitHub Copilot, Posit Assistant)

