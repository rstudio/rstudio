## RStudio 2027.01.0 "Pleated Snowdrop" Release Notes

### New
- ([#19960](https://github.com/rstudio/rstudio/issues/19960)): Ctrl+2 (Move Focus to Console) pressed in a shell script now focuses the Terminal
- ([#19963](https://github.com/rstudio/rstudio/pull/19963)): The editor now supports CMake: `CMakeLists.txt` and `*.cmake` files open with syntax highlighting, automatic indentation, code folding and comment toggling, and the Source button of a `*.cmake` script (now Run Script) runs it with `cmake -P` in the Terminal.

### Fixed
- ([#19791](https://github.com/rstudio/rstudio/issues/19791)): Fixed an issue where RStudio Desktop could show a blank window when software that filters local network traffic (such as an ad blocker, antivirus, or VPN) cut off the connection to the R session while the IDE was loading. RStudio now shows the "Cannot Connect to R" page instead, and that page's Retry link reloads the IDE.
- ([#19964](https://github.com/rstudio/rstudio/pull/19964)): Reloading the browser while R is busy no longer occasionally leaves RStudio on "R is taking longer to start than usual"

### Dependencies
- rig 0.11.1
- Copilot Language Server 1.577.0
- Node.js 24.23.0 (GitHub Copilot, Posit Assistant)

