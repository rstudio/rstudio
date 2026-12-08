## RStudio 2027.01.0 "Pleated Snowdrop" Release Notes

### New
- ([#19963](https://github.com/rstudio/rstudio/pull/19963)): The editor now supports CMake: `CMakeLists.txt` and `*.cmake` files open with syntax highlighting, automatic indentation, code folding and comment toggling, and the Source button of a `*.cmake` script (now Run Script) runs it with `cmake -P` in the Terminal.

### Fixed
- ([#19973](https://github.com/rstudio/rstudio/issues/19973)): RStudio no longer rewrites state files under a project's `.Rproj.user` directory that haven't changed. Previously, each change to the state of the UI (e.g. resizing a pane) saved all of it again, and each change to an open document saved its properties again, which made RStudio slow to respond when the project was on a network drive.

### Dependencies
-

