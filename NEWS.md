## RStudio 2027.01.0 "Pleated Snowdrop" Release Notes

### New
-

### Fixed
- ([#19934](https://github.com/rstudio/rstudio/issues/19934)): A failure to detach the `.conflicts` environment before linting an R document is now logged, rather than silently ignored.
- ([#13787](https://github.com/rstudio/rstudio/issues/13787)): [Accessibility] Fixed an issue where, with screen reader support on, pressing Enter on the source editor's focused gutter did nothing. Enter now moves focus to the nearest fold widget or diagnostic icon in view, where the arrow keys move between them and Enter or Space activates the one in focus.
- ([#19956](https://github.com/rstudio/rstudio/issues/19956)): Fixed an issue where `.Rproj.user` was added to a project's `.gitignore` again each time the project was opened, when the project's Git repository was one that uses SHA-256 object names, is a partial clone, or stores its refs as reftables.
-

### Dependencies
- libgit2 1.9.7
-

