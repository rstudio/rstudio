## RStudio 2027.01.0 "Pleated Snowdrop" Release Notes

### New
- ([#19960](https://github.com/rstudio/rstudio/issues/19960)): Ctrl+2 (Move Focus to Console) pressed in a shell script now focuses the Terminal
- ([#19963](https://github.com/rstudio/rstudio/pull/19963)): The editor now supports CMake: `CMakeLists.txt` and `*.cmake` files open with syntax highlighting, automatic indentation, code folding and comment toggling, and the Source button of a `*.cmake` script (now Run Script) runs it with `cmake -P` in the Terminal.
- ([#19711](https://github.com/rstudio/rstudio/issues/19711)): Added Explain with Posit Assistant, which asks Posit Assistant to explain code, console output, an R error, or an object in the Environment pane. It is available from the Code menu, the Command Palette, a new button on the traceback shown with an error in the console or in chunk output, and the menu opened by right-clicking code in the source editor, output in the console, or an object in the Environment pane. In a browser, where the browser's own menu can't be added to, RStudio shows a menu of its own there with Cut, Copy, Paste and Select All; hold Shift while right-clicking for the browser's menu. The request is placed in the chat input, where it can be edited before it is sent.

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
- ([#20018](https://github.com/rstudio/rstudio/issues/20018)): [Accessibility] Text now meets WCAG's 4.5:1 minimum contrast in these places: comments, operators, `TRUE`/`FALSE`/`NULL` and other tokens in the default Textmate editor theme, including in R Markdown chunks; the package names and other hints in the code completion list; "(None)" in the SSH key box in Global Options; and placeholder text in read-only boxes such as Project Options' scratch path
- ([#19920](https://github.com/rstudio/rstudio/issues/19920)): [Accessibility] Section titles in Global Options and Project Options, such as "Assistive Tools" and "Other" in the Accessibility pane, are now marked up as headings, so screen readers announce them as headings and can move between them

### Dependencies
- OpenSSL 3.5.10 (macOS and Windows)
- rig 0.11.1
- Copilot Language Server 1.577.0
- Node.js 24.23.0 (GitHub Copilot, Posit Assistant)

