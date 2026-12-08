## RStudio 2027.01.0 "Pleated Snowdrop" Release Notes

### New
- ([#19963](https://github.com/rstudio/rstudio/pull/19963)): The editor now supports CMake: `CMakeLists.txt` and `*.cmake` files open with syntax highlighting, automatic indentation, code folding and comment toggling, and the Source button of a `*.cmake` script (now Run Script) runs it with `cmake -P` in the Terminal.
- ([#19711](https://github.com/rstudio/rstudio/issues/19711)): Added Explain with Posit Assistant, which asks Posit Assistant to explain code, console output, an R error, or an object in the Environment pane. It is available from the Code menu, the Command Palette, a new button on the traceback shown with an error in the console or in chunk output, and the menu opened by right-clicking code in the source editor, output in the console, or an object in the Environment pane. In a browser, where the browser's own menu can't be added to, RStudio shows a menu of its own there with Cut, Copy, Paste and Select All; hold Shift while right-clicking for the browser's menu. The request is placed in the chat input, where it can be edited before it is sent.

### Fixed
-

### Dependencies
-

