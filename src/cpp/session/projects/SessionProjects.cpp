/*
 * SessionProjects.cpp
 *
 * Copyright (C) 2022 by Posit Software, PBC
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

#include <session/projects/SessionProjects.hpp>
#include <session/projects/SessionProjectsOverlay.hpp>

#include <shared_core/Memory.hpp>

#include <core/Exec.hpp>
#include <core/FileSerializer.hpp>
#include <core/http/URL.hpp>
#include <core/r_util/RSessionContext.hpp>

#include <session/SessionModuleContext.hpp>
#include <session/SessionProjectTemplate.hpp>
#include <session/SessionScopes.hpp>
#include <session/prefs/UserPrefs.hpp>
#include <session/prefs/UserState.hpp>

#include <r/RExec.hpp>
#include <r/RRoutines.hpp>
#include <r/session/RSessionUtils.hpp>

#include "SessionProjectFirstRun.hpp"
#include "SessionProjectsInternal.hpp"
#include "../modules/SessionTrust.hpp"

using namespace rstudio::core;

namespace rstudio {
namespace session {
namespace projects {

namespace {

// leaked: the file monitor thread calls back into this for its filter (#18318)
ProjectContext& s_projectContext = core::make_leaked<ProjectContext>();

core::r_util::ProjectId s_projectId;



// whether the reduced background file operations notice has been printed in
// this project session. an rsession process is suspended and resumed (and
// Restart R goes through the same path), so the flag is carried in the
// persisted session state rather than tied to the process: the notice is then
// printed once per project session, and again only when a restart first turns
// the reduction on (#19240).
const char* const kReducedFileOpsNoticeShown = "reduced-fileops-notice-shown";
bool s_reducedFileOpsNoticeShown = false;

void onSuspend(Settings* pSettings)
{
   // on suspend write out current project path as the one to use
   // on resume. we read this back in initialize (rather than in
   // the onResume handler) because we need it very early in the
   // processes lifetime and onResume happens too late
   projects::ProjectsSettings(options().userScratchPath()).
         setNextSessionProject(s_projectContext.file().getAbsolutePath());

   pSettings->set(kReducedFileOpsNoticeShown, s_reducedFileOpsNoticeShown);
}

void onResume(const Settings& settings)
{
   s_reducedFileOpsNoticeShown = settings.getBool(kReducedFileOpsNoticeShown, false);
}

// the project scratch path file, if it exists, contains the path
// to an external project scratch path -- basically allowing users
// to move .Rproj.user to an external location for a particular project
FilePath projectScratchPathFile()
{
   static FilePath instance = s_projectContext
         .directory()
         .completePath(".Rproj.user")
         .completePath(prefs::userState().contextId())
         .completePath("scratch-path");
   
   return instance;
}

Error readProjectScratchPath(std::string* pScratchPath)
{
   return core::readStringFromFile(projectScratchPathFile(), pScratchPath);
}

Error writeProjectScratchPath(const json::Object& configJson)
{
   std::string scratchPath;
   Error error = json::readObject(configJson, "scratch_path", scratchPath);
   if (error)
      return error;
   
   FilePath scratchPathFile = projectScratchPathFile();
   if (scratchPath.empty())
      return scratchPathFile.removeIfExists();
   
   error = scratchPathFile.getParent().ensureDirectory();
   if (error)
      return error;

   error = core::writeStringToFileAtomic(scratchPathFile, scratchPath);
   if (error)
      return error;
   
   return Success();
}

Error validateProjectPath(const json::JsonRpcRequest& request,
                          json::JsonRpcResponse* pResponse)
{
   std::string projectFile;
   Error error = json::readParams(request.params, &projectFile);
   if (error)
      return error;

   FilePath projectFilePath = module_context::resolveAliasedPath(projectFile);
   if (projectFilePath.exists())
   {
      // ensure that the project directory and project file are writeable
      bool writeable = true;

// TODO: how to handle on Windows?
#ifndef _WIN32
      error = projectFilePath.isWriteable(writeable);
      if (error)
         return error;

      if (writeable)
      {
         error = projectFilePath.getParent().isWriteable(writeable);
         if (error)
            return error;
      }
#endif

      pResponse->setResult(writeable);
   }
   else
   {
      pResponse->setResult(false);
   }

   return Success();
}

Error getProjectFilePath(const json::JsonRpcRequest& request,
                         json::JsonRpcResponse* pResponse)
{
   std::string projectIdParam;
   Error error = json::readParams(request.params, &projectIdParam);
   if (error)
      return error;

   // project dir from id
   core::r_util::ProjectId projectId(projectIdParam);
   std::string project = session::projectIdToProject(
            options().userScratchPath(),
            FilePath(options().getOverlayOption(kSessionSharedStoragePath)),
            projectId);

   // resolve to project file
   FilePath projectPath = module_context::resolveAliasedPath(project);
   if (!project.empty() && projectPath.exists())
   {
      FilePath projectFile = r_util::projectFromDirectory(projectPath);
      if (projectFile.exists())
         pResponse->setResult(module_context::createAliasedPath(projectFile));
      else
         pResponse->setResult("");
   }
   else
   {
      pResponse->setResult("");
   }

   return Success();
}

bool findProjectFile(const std::string& path, std::string* pResult)
{
   // Tries to find an EXISTING .Rproj file in the input path. If found, sets the
   // path in pResult and return true. Otherwise returns false.
   //
   // If input specifies an existing .Rproj file, e.g. (/home/gary/foo/existing.Rproj),
   // sets that as the result and returns true.
   //
   // Otherwise, looks for an .Rproj file in the specified path as follows:
   //
   // 1. If it finds an .Rproj with same name as folder, returns it:
   //          /home/gary/foo -> /home/gary/foo/foo.Rproj
   //
   // 2. If it finds a single .Rproj in the folder, returns it:
   //
   // 3. If there are multiple .Rproj's in the folder, returns the most recently modified.
   //
   // 4. If none are found, returns false.
   std::string folder = path;
   boost::algorithm::trim(folder);
   FilePath projectFilePath = module_context::resolveAliasedPath(folder);
   if (!projectFilePath.exists())
   {
      return false;
   }
   if (!projectFilePath.isDirectory())
   {
      // handle being passed full path to an existing .Rproj file
      if (projectFilePath.getExtensionLowerCase() == ".rproj")
      {
         *pResult = folder;
         return true;
      }
      else
      {
         return false;
      }
   }

   FilePath resultPath = r_util::projectFromDirectory(projectFilePath);
   *pResult = module_context::createAliasedPath(resultPath);
   return resultPath.exists();
}

// Find an existing .Rproj in a folder, return its full path. Returns empty
// string if none found.
Error findProjectInFolder(const json::JsonRpcRequest& request,
                          json::JsonRpcResponse* pResponse)
{
   std::string folder;
   Error error = json::readParams(request.params, &folder);
   if (error)
      return error;

   std::string result;
   findProjectFile(folder, &result);
   pResponse->setResult(result);
   return Success();
}

Error getNewProjectContext(const json::JsonRpcRequest& request,
                           json::JsonRpcResponse* pResponse)
{
   json::Object contextJson;

   contextJson["rcpp_available"] = module_context::isPackageInstalled("Rcpp");
   contextJson["packrat_available"] =
         module_context::packratContext().available &&
         module_context::canBuildCpp();
   contextJson["working_directory"] = module_context::createAliasedPath(
         r::session::utils::safeCurrentPath());

   pResponse->setResult(contextJson);

   return Success();
}

Error initializeProjectFromTemplate(const FilePath& projectFilePath,
                                    const json::Value& projectTemplateOptions)
{
   using namespace modules::projects::templates;
   using namespace r::exec;
   Error error;

   json::Object descriptionJson;
   json::Object inputsJson;
   error = json::readObject(projectTemplateOptions.getObject(),
                            "description", descriptionJson,
                            "inputs", inputsJson);
   if (error)
      return error;

   FilePath projectPath = projectFilePath.getParent();

   return r::exec::RFunction(".rs.initializeProjectFromTemplate")
         .addParam(projectFilePath.getAbsolutePath())
         .addParam(projectPath.getAbsolutePath())
         .addParam(descriptionJson)
         .addParam(inputsJson)
         .call();

}

Error addFirstRunDocsForTemplate(const FilePath& projectFilePath,
                                 const json::Value& projectTemplateOptions)
{
   if (projectTemplateOptions.isNull() || !json::isType<json::Object>(projectTemplateOptions))
      return Success();

   json::Object descriptionJson;
   Error error = json::readObject(projectTemplateOptions.getObject(),
                                  "description", descriptionJson);
   if (error)
      return error;

   json::Value openFilesJson = descriptionJson["open_files"];
   if (openFilesJson.isNull())
      return Success();

   if (!openFilesJson.isArray())
   {
      LOG_WARNING_MESSAGE("Template 'open_files' field is not an array");
      return Success();
   }

   json::Array openFiles = openFilesJson.getArray();
   if (openFiles.isEmpty())
      return Success();

   return r::exec::RFunction(".rs.addFirstRunDocumentsForTemplate")
         .addParam(projectFilePath.getAbsolutePath())
         .addParam(projectFilePath.getParent().getAbsolutePath())
         .addParam(openFiles)
         .call();
}

Error createProject(const json::JsonRpcRequest& request,
                    json::JsonRpcResponse* pResponse)
{
   // read params
   std::string projectFile;
   json::Value newPackageJson;
   json::Value newShinyAppJson;
   json::Value projectTemplateOptions;
   Error error = json::readParams(request.params,
                                  &projectFile,
                                  &newPackageJson,
                                  &newShinyAppJson,
                                  &projectTemplateOptions);
   if (error)
      return error;
   FilePath projectFilePath = module_context::resolveAliasedPath(projectFile);

   FilePath projectDir = projectFilePath.getParent();
   error = overlay::ensureProjectIdForPath(projectDir);
   if (error)
      LOG_ERROR(error);

   // new shiny or quarto project
   if (!newShinyAppJson.isNull())
   {
      // error if the dir already exists
      FilePath appDir = projectFilePath.getParent();
      if (appDir.exists())
         return core::fileExistsError(ERROR_LOCATION);

      // now create it
      Error error = appDir.ensureDirectory();
      if (error)
         return error;

      // new shiny project

      // copy app.R into the project
      FilePath shinyDir = session::options().rResourcesPath()
                                            .completeChildPath("templates/shiny");

      error = shinyDir.completeChildPath("app.R").copy(appDir.completeChildPath("app.R"));
      if (error)
         LOG_ERROR(error);


      std::string existingProjectFilePath;
      if (!findProjectFile(projectFilePath.getParent().getAbsolutePath(), &existingProjectFilePath))
      {
         // create the project file
         Error error = r_util::writeProjectFile(projectFilePath,
                                         ProjectContext::buildDefaults(),
                                         ProjectContext::defaultConfig());
         if (error)
            return error;
         
      }
      else
      {
         pResponse->setResult(existingProjectFilePath);
      }
      
      // add first run actions for the source files
      addFirstRunDocs(projectFilePath, { "app.R" });
      
      // all done
      return Success();
   }


   // if we have a custom project template, call that first
   if (!projectTemplateOptions.isNull() &&
       json::isType<json::Object>(projectTemplateOptions))
   {
      Error error = initializeProjectFromTemplate(projectFilePath, projectTemplateOptions);
      if (error)
         return error;
   }

   // default project scaffolding
   error = projectFilePath.getParent().ensureDirectory();
   if (error)
      return error;

   std::string existingProjectFilePath;
   FilePath resolvedProjectFilePath = projectFilePath;
   if (!findProjectFile(projectFilePath.getParent().getAbsolutePath(), &existingProjectFilePath))
   {
      // create the project file
      error = r_util::writeProjectFile(projectFilePath,
                                       ProjectContext::buildDefaults(),
                                       ProjectContext::defaultConfig());
      if (error)
         return error;

      FilePath projectDir = projectFilePath.getParent();
      overlay::onCreateProject(projectDir);
   }
   else
   {
      resolvedProjectFilePath = FilePath(existingProjectFilePath);
      pResponse->setResult(existingProjectFilePath);
   }

   // register first-run docs for the template now that the .Rproj file exists
   error = addFirstRunDocsForTemplate(resolvedProjectFilePath, projectTemplateOptions);
   if (error)
   {
      error.addProperty("project", resolvedProjectFilePath.getAbsolutePath());
      LOG_ERROR(error);
   }

   return Success();
}

Error createProjectFile(const json::JsonRpcRequest& request,
                        json::JsonRpcResponse* pResponse)
{
   using namespace projects;

   std::string projDir;
   Error error = json::readParams(request.params, &projDir);
   if (error)
      return error;

   // Resolve the path and ensure it exists
   FilePath projDirPath = module_context::resolveAliasedPath(projDir);
   FilePath projFilePath;
   if (!projDirPath.exists())
   {
      return pathNotFoundError(projDir, ERROR_LOCATION);
   }

   // Check for an existing project file in the directory
   projFilePath = r_util::projectFromDirectory(projDirPath);

   if (projFilePath.isEmpty())
   {
      // We didn't find a project file, so we need to make one. Use the name of the project
      // directory as the filename.
      projFilePath = projDirPath.completePath(projDirPath.getFilename() + ".Rproj");
      error = r_util::writeProjectFile(
               projFilePath,
               ProjectContext::buildDefaults(),
               ProjectContext::defaultConfig());

      if (error)
         LOG_ERROR(error);
   }

   // Return the name of the discovered and/or created .Rproj filename
   pResponse->setResult(module_context::createAliasedPath(projFilePath));
   return Success();
}

json::Object projectConfigJson(const r_util::RProjectConfig& config)
{
   json::Object configJson;
   configJson["version"] = config.version;
   json::Object rVersionJson;
   rVersionJson["number"] = config.rVersion.number;
   rVersionJson["arch"] = config.rVersion.arch;
   configJson["r_version"] = rVersionJson;
   configJson["restore_workspace"] = config.restoreWorkspace;
   configJson["save_workspace"] = config.saveWorkspace;
   configJson["always_save_history"] = config.alwaysSaveHistory;
   configJson["enable_code_indexing"] = config.enableCodeIndexing;
   configJson["use_spaces_for_tab"] = config.useSpacesForTab;
   configJson["num_spaces_for_tab"] = config.numSpacesForTab;
   configJson["tab_character_width"] = config.tabCharacterWidth;
   configJson["use_native_pipe_operator"] = config.useNativePipeOperator;
   configJson["auto_append_newline"] = config.autoAppendNewline;
   configJson["strip_trailing_whitespace"] = config.stripTrailingWhitespace;
   configJson["line_endings"] = config.lineEndings;
   configJson["default_encoding"] = config.encoding;
   configJson["default_sweave_engine"] = config.defaultSweaveEngine;
   configJson["default_latex_program"] = config.defaultLatexProgram;
   configJson["root_document"] = config.rootDocument;
   configJson["build_type"] = config.buildType;
   configJson["package_use_devtools"] = config.packageUseDevtools;
   configJson["package_clean_before_install"] = config.packageCleanBeforeInstall;
   configJson["package_path"] = config.packagePath;
   configJson["package_install_args"] = config.packageInstallArgs;
   configJson["package_build_args"] = config.packageBuildArgs;
   configJson["package_build_binary_args"] = config.packageBuildBinaryArgs;
   configJson["package_check_args"] = config.packageCheckArgs;
   configJson["package_roxygenize"] = config.packageRoxygenize;
   configJson["makefile_path"] = config.makefilePath;
   configJson["website_path"] = config.websitePath;
   configJson["custom_script_path"] = config.customScriptPath;
   configJson["tutorial_path"] = config.tutorialPath;
   configJson["quit_child_processes_on_exit"] = config.quitChildProcessesOnExit;
   configJson["disable_execute_rprofile"] = config.disableExecuteRprofile;
   configJson["markdown_wrap"] = config.markdownWrap;
   configJson["markdown_wrap_at_column"] = config.markdownWrapAtColumn;
   configJson["markdown_references"] = config.markdownReferences;
   configJson["markdown_canonical"] = config.markdownCanonical;
   configJson["python_type"] = config.pythonType;
   configJson["python_version"] = config.pythonVersion;
   configJson["python_path"] = config.pythonPath;
   configJson["spelling_dictionary"] = config.spellingDictionary;
   if (config.zoteroLibraries.has_value())
      configJson["zotero_libraries"] = json::toJsonArray(config.zoteroLibraries.get());
   else
      configJson["zotero_libraries"] = json::Value(); // null
   configJson["project_name"] = config.projectName;
   configJson["editor_theme"] = config.editorTheme;

   // scratch path
   std::string scratchPath;
   Error error = readProjectScratchPath(&scratchPath);
   if (error && !isFileNotFoundError(error))
      LOG_ERROR(error);

   if (!scratchPath.empty())
      configJson["scratch_path"] = scratchPath;
   
   return configJson;
}

json::Object projectBuildOptionsJson()
{
   RProjectBuildOptions buildOptions;
   Error error = s_projectContext.readBuildOptions(&buildOptions);
   if (error)
      LOG_ERROR(error);

   json::Object buildOptionsJson;
   buildOptionsJson["makefile_args"] = buildOptions.makefileArgs;
   buildOptionsJson["preview_website"] = buildOptions.previewWebsite;
   buildOptionsJson["live_preview_website"] = buildOptions.livePreviewWebsite;
   buildOptionsJson["website_output_format"] = buildOptions.websiteOutputFormat;

   json::Object autoRoxJson;
   autoRoxJson["run_on_check"] = buildOptions.autoRoxygenizeForCheck;
   autoRoxJson["run_on_package_builds"] = buildOptions.autoRoxygenizeForBuildPackage;
   autoRoxJson["run_on_build_and_reload"] = buildOptions.autoRoxygenizeForBuildAndReload;
   buildOptionsJson["auto_roxygenize_options"] = autoRoxJson;

   return buildOptionsJson;
}

json::Object projectVcsOptionsJson()
{
   RProjectVcsOptions vcsOptions;
   Error error = s_projectContext.readVcsOptions(&vcsOptions);
   if (error)
      LOG_ERROR(error);
   json::Object vcsOptionsJson;
   vcsOptionsJson["active_vcs_override"] = vcsOptions.vcsOverride;
   return vcsOptionsJson;
}

json::Object projectVcsContextJson()
{
   module_context::VcsContext vcsContext = module_context::vcsContext(
                                             s_projectContext.directory());

   json::Object contextJson;
   contextJson["detected_vcs"] = vcsContext.detectedVcs;
   json::Array applicableJson;
   for (const std::string& vcs : vcsContext.applicableVcs)
   {
      applicableJson.push_back(vcs);
   }
   contextJson["applicable_vcs"] = applicableJson;

   contextJson["svn_repository_root"] = vcsContext.svnRepositoryRoot;
   contextJson["git_remote_origin_url"] = vcsContext.gitRemoteOriginUrl;

   return contextJson;
}

json::Object projectBuildContextJson()
{
   using namespace module_context;
   json::Object contextJson;
   contextJson["roxygen2_installed"] = isMinimumRoxygenInstalled();
   contextJson["devtools_installed"] = isMinimumDevtoolsInstalled();
   contextJson["website_output_formats"] = websiteOutputFormatsJson();
   return contextJson;
}

json::Object projectAssistantOptionsJson()
{
   RProjectAssistantOptions assistantOptions;
   Error error = s_projectContext.readAssistantOptions(&assistantOptions);
   if (error)
      LOG_ERROR(error);

   json::Object assistantOptionsJson;
   assistantOptionsJson["assistant"] = assistantOptions.assistant;
   assistantOptionsJson["chat_provider"] = assistantOptions.chatProvider;
   assistantOptionsJson["copilot_enabled"] = assistantOptions.copilotEnabled;
   assistantOptionsJson["copilot_indexing_enabled"] = assistantOptions.copilotIndexingEnabled;
   return assistantOptionsJson;
}

void setProjectConfig(const r_util::RProjectConfig& config)
{
   // set it
   s_projectContext.setConfig(config);
   
   // notify listeners
   module_context::events().onProjectConfigUpdated();

   // sync underlying R setting
   module_context::syncRSaveAction();
}


void syncProjectFileChanges()
{
   FilePath projectFile = s_projectContext.file();
   
   // read project file config
   bool providedDefaults;
   std::string userErrMsg;
   r_util::RProjectConfig config;
   Error error = r_util::readProjectFile(projectFile,
                                         ProjectContext::defaultConfig(),
                                         ProjectContext::buildDefaults(),
                                         &config,
                                         &providedDefaults,
                                         &userErrMsg);
   if (error)
   {
      if (!projectFile.isEmpty())
         LOG_ERROR(error);
      
      return;
   }

   // set config
   setProjectConfig(config);
}


Error readProjectOptions(const json::JsonRpcRequest& request,
                        json::JsonRpcResponse* pResponse)
{
   // read the latest config from disk
   syncProjectFileChanges();

   // get project config json
   json::Object configJson = projectConfigJson(s_projectContext.config());

   // create project options json
   json::Object optionsJson;
   optionsJson["config"] = configJson;
   optionsJson["vcs_options"] = projectVcsOptionsJson();
   optionsJson["vcs_context"] = projectVcsContextJson();
   optionsJson["build_options"] = projectBuildOptionsJson();
   optionsJson["build_context"] = projectBuildContextJson();
   optionsJson["packrat_options"] = module_context::packratOptionsAsJson();
   optionsJson["packrat_context"] = module_context::packratContextAsJson();
   optionsJson["renv_options"] = module_context::renvOptionsAsJson();
   optionsJson["renv_context"] = module_context::renvContextAsJson();
   optionsJson["assistant_options"] = projectAssistantOptionsJson();
   json::Object localPrefs = prefs::readLocalProjectPrefs();
   optionsJson["local_prefs"] = localPrefs;
   optionsJson["trust_status"] = modules::trust::projectTrustStatus();

   pResponse->setResult(optionsJson);
   return Success();
}


Error rProjectVcsOptionsFromJson(const json::Object& optionsJson,
                                 RProjectVcsOptions* pOptions)
{
   return json::readObject(
         optionsJson,
         "active_vcs_override", pOptions->vcsOverride);
}

Error rProjectBuildOptionsFromJson(const json::Object& optionsJson,
                                   RProjectBuildOptions* pOptions)
{
   json::Object autoRoxJson;
   Error error = json::readObject(
       optionsJson,
       "makefile_args", pOptions->makefileArgs,
       "preview_website", pOptions->previewWebsite,
       "live_preview_website", pOptions->livePreviewWebsite,
       "website_output_format", pOptions->websiteOutputFormat,
       "auto_roxygenize_options", autoRoxJson);
   if (error)
      return error;

   return json::readObject(
       autoRoxJson,
       "run_on_check", pOptions->autoRoxygenizeForCheck,
       "run_on_package_builds", pOptions->autoRoxygenizeForBuildPackage,
       "run_on_build_and_reload", pOptions->autoRoxygenizeForBuildAndReload);
}

Error rProjectAssistantOptionsFromJson(const json::Object& optionsJson,
                                       RProjectAssistantOptions* pOptions)
{
   std::string assistant;
   std::string chatProvider;
   int copilotEnabled, copilotIndexingEnabled;
   Error error = json::readObject(
            optionsJson,
            "assistant", assistant,
            "chat_provider", chatProvider,
            "copilot_enabled", copilotEnabled,
            "copilot_indexing_enabled", copilotIndexingEnabled);
   if (error)
      return error;

   using r_util::YesNoAskValue;
   pOptions->assistant = assistant;
   pOptions->chatProvider = chatProvider;
   pOptions->copilotEnabled = static_cast<YesNoAskValue>(copilotEnabled);
   pOptions->copilotIndexingEnabled = static_cast<YesNoAskValue>(copilotIndexingEnabled);
   return Success();
}


Error writeProjectConfig(const json::Object& configJson)
{
   // read the config
   r_util::RProjectConfig config;
   Error error = json::readObject(
                    configJson,
                    "version", config.version,
                    "restore_workspace", config.restoreWorkspace,
                    "save_workspace", config.saveWorkspace,
                    "always_save_history", config.alwaysSaveHistory,
                    "enable_code_indexing", config.enableCodeIndexing,
                    "use_spaces_for_tab", config.useSpacesForTab,
                    "num_spaces_for_tab", config.numSpacesForTab,
                    "use_native_pipe_operator", config.useNativePipeOperator,
                    "default_encoding", config.encoding,
                    "default_sweave_engine", config.defaultSweaveEngine,
                    "default_latex_program", config.defaultLatexProgram,
                    "root_document", config.rootDocument,
                    "quit_child_processes_on_exit", config.quitChildProcessesOnExit);
   if (error)
      return error;

   // get the default_open_files options
   // this is currently not writeable by the UI
   // so we need to make sure we persist the current value
   bool providedDefaults;
   std::string userErrMsg;
   r_util::RProjectConfig existingConfig;
   error = r_util::readProjectFile(s_projectContext.file(),
                                         ProjectContext::defaultConfig(),
                                         ProjectContext::buildDefaults(),
                                         &existingConfig,
                                         &providedDefaults,
                                         &userErrMsg);
   if (error)
   {
      LOG_ERROR(error);
   }
   else
   {
      config.sortedFields = existingConfig.sortedFields;
      if (!existingConfig.defaultOpenDocs.empty())
      {
         config.defaultOpenDocs = existingConfig.defaultOpenDocs;
      }

      if (!existingConfig.defaultTutorial.empty())
      {
         config.defaultTutorial = existingConfig.defaultTutorial;
      }
   }

   error = json::readObject(
                    configJson,
                    "auto_append_newline", config.autoAppendNewline,
                    "strip_trailing_whitespace", config.stripTrailingWhitespace,
                    "line_endings", config.lineEndings);
   if (error)
      return error;

   error = json::readObject(
                    configJson,
                    "build_type", config.buildType,
                    "package_use_devtools", config.packageUseDevtools,
                    "package_clean_before_install", config.packageCleanBeforeInstall,
                    "package_path", config.packagePath,
                    "package_install_args", config.packageInstallArgs,
                    "package_build_args", config.packageBuildArgs,
                    "package_build_binary_args", config.packageBuildBinaryArgs,
                    "package_check_args", config.packageCheckArgs,
                    "package_roxygenize", config.packageRoxygenize,
                    "makefile_path", config.makefilePath,
                    "website_path", config.websitePath,
                    "custom_script_path", config.customScriptPath,
                    "tutorial_path", config.tutorialPath);
   if (error)
      return error;

   error = json::readObject(configJson, "disable_execute_rprofile", config.disableExecuteRprofile);
   if (error)
      return error;

   // read the r version info
   json::Object rVersionJson;
   error = json::readObject(configJson, "r_version", rVersionJson);
   if (error)
      return error;
   error = json::readObject(rVersionJson,
                            "number", config.rVersion.number,
                            "arch", config.rVersion.arch);
   if (error)
      return error;

   // read markdown options
   error = json::readObject(configJson,
                            "markdown_wrap", config.markdownWrap,
                            "markdown_wrap_at_column", config.markdownWrapAtColumn,
                            "markdown_references", config.markdownReferences,
                            "markdown_canonical", config.markdownCanonical);
   if (error)
      return error;

   // read zotero options
   error = json::readObject(configJson, "zotero_libraries", config.zoteroLibraries);
   if (error)
      return error;

   // read python options
   error = json::readObject(configJson,
                            "python_type", config.pythonType,
                            "python_version", config.pythonVersion,
                            "python_path", config.pythonPath);

   if (error)
      return error;

   // ensure Python path is project-relative
   FilePath projectDir = s_projectContext.directory();
   FilePath pythonPath = module_context::resolveAliasedPath(config.pythonPath);
   if (pythonPath.isWithin(projectDir))
      config.pythonPath = pythonPath.getRelativePath(projectDir);

   // read spelling options
   error = json::readObject(configJson,
                            "spelling_dictionary", config.spellingDictionary);
   if (error)
      return error;

   // project name
   error = json::readObject(configJson,
                            "project_name", config.projectName);
   if (error)
      return error;
  
   // editor theme -- a missing key preserves the existing value, while an
   // explicit empty string from the Appearance pane clears the project override
   config.editorTheme = resolveWrittenEditorTheme(existingConfig.editorTheme, configJson);

   // tab character width -- likewise, a missing key preserves the existing value
   error = json::getOptionalParam(configJson,
                                  "tab_character_width",
                                  existingConfig.tabCharacterWidth,
                                  &(config.tabCharacterWidth));
   if (error)
      return error;

   // project id
   config.projectId = existingConfig.projectId;

   // write the config
   error = r_util::writeProjectFile(s_projectContext.file(),
                                    ProjectContext::buildDefaults(),
                                    config);
   if (error)
      return error;
   
   // set the config
   setProjectConfig(config);

   // persist the project scratch path
   error = writeProjectScratchPath(configJson);
   if (error)
      LOG_ERROR(error);

   overlay::onProjectConfigUpdate(existingConfig, config);

   return Success();
}

Error writeProjectConfigRpc(const json::JsonRpcRequest& request,
                            json::JsonRpcResponse* pResponse)
{
   json::Object configJson;
   Error error = json::readParam(request.params, 0, &configJson);
   if (error)
      return error;

   return writeProjectConfig(configJson);
}

Error writeProjectOptions(const json::JsonRpcRequest& request,
                          json::JsonRpcResponse* pResponse)
{
   json::Object configJson, vcsOptionsJson, buildOptionsJson, assistantOptionsJson,
      localPrefsJson;
   Error error = json::readObjectParam(request.params, 0,
                                       "config", &configJson,
                                       "vcs_options", &vcsOptionsJson,
                                       "build_options", &buildOptionsJson,
                                       "assistant_options", &assistantOptionsJson,
                                       "local_prefs", &localPrefsJson);
   if (error)
      return error;

   // write project config
   error = writeProjectConfig(configJson);
   if (error)
      return error;

   // read the vcs options
   RProjectVcsOptions vcsOptions;
   error = rProjectVcsOptionsFromJson(vcsOptionsJson, &vcsOptions);
   if (error)
      return error;

   // read the build options. start from the stored ones: the configure
   // settings are not part of the project options the client sends (they
   // are set with set_build_configure_options), and must survive this write
   RProjectBuildOptions buildOptions;
   error = s_projectContext.readBuildOptions(&buildOptions);
   if (error)
      LOG_ERROR(error);

   error = rProjectBuildOptionsFromJson(buildOptionsJson, &buildOptions);
   if (error)
      return error;

   // read the assistant options
   RProjectAssistantOptions assistantOptions;
   error = rProjectAssistantOptionsFromJson(assistantOptionsJson, &assistantOptions);
   if (error)
      return error;

   // write the vcs options
   error = s_projectContext.writeVcsOptions(vcsOptions);
   if (error)
      LOG_ERROR(error);

   // write the build options
   error = s_projectContext.writeBuildOptions(buildOptions);
   if (error)
      LOG_ERROR(error);

   // write the assistant options
   error = s_projectContext.writeAssistantOptions(assistantOptions);
   if (error)
      LOG_ERROR(error);

   // write local project prefs
   error = prefs::writeLocalProjectPrefs(localPrefsJson);
   if (error)
      LOG_ERROR(error);

   // write trust status if provided
   json::Object allOptions;
   error = json::readParam(request.params, 0, &allOptions);
   if (!error)
   {
      auto it = allOptions.find("trust_status");
      if (it != allOptions.end() && json::isType<std::string>((*it).getValue()))
      {
         std::string trustStatus = (*it).getValue().getString();
         FilePath directory = s_projectContext.directory();

         if (trustStatus == modules::trust::kTrustStatusTrusted)
            error = modules::trust::grantTrust(directory);
         else if (trustStatus == modules::trust::kTrustStatusUntrusted)
            error = modules::trust::revokeTrust(directory);
         else if (trustStatus == modules::trust::kTrustStatusDefault)
            error = modules::trust::resetTrust(directory);

         if (error)
            LOG_ERROR(error);
      }
   }

   // notify modules
   module_context::events().onProjectOptionsUpdated();

   return Success();
}

Error writeProjectVcsOptions(const json::JsonRpcRequest& request,
                             json::JsonRpcResponse* /*pResponse*/)
{
   // read the vcs options
   json::Object vcsOptionsJson;
   Error error = json::readParam(request.params, 0, &vcsOptionsJson);
   if (error)
      return error;
   RProjectVcsOptions vcsOptions;
   error = rProjectVcsOptionsFromJson(vcsOptionsJson, &vcsOptions);
   if (error)
      return error;

   // write the vcs options
   error = s_projectContext.writeVcsOptions(vcsOptions);
   if (error)
      LOG_ERROR(error);

   return Success();
}

void saveLastProjectPath()
{
   projects::ProjectsSettings(options().userScratchPath()).
                        setLastProjectPath(s_projectContext.file());
}

void onQuit()
{
   saveLastProjectPath();
}

void afterSessionInitHook(bool)
{
   // After fully successful startup, wait 30 seconds (default) and then write the last project
   // path. This project path will get restored at startup, so we want to be very confident it
   // doesn't crash or misbehave on load.
   module_context::scheduleDelayedWork(
         boost::posix_time::seconds(
            prefs::userPrefs().projectSafeStartupSeconds()),
         saveLastProjectPath, true);

   // if background file operations have been reduced for this project (e.g.
   // because it lives on a network or remote filesystem), let the user know,
   // since some live-updating behaviors (file monitoring, indexing) are off.
   // emitted via R's message() so it renders as an informational console
   // message. See https://github.com/rstudio/rstudio/issues/10417.
   //
   // the message is persisted with the console output and replayed when a
   // suspended session resumes, so it is only printed when this project
   // session has not printed it yet (#19240). the flag is dropped while the
   // reduction is off, so turning it on again later announces it again.
   //
   // the show_reduced_file_operations_notice preference turns the notice off
   // for users (or, set by an administrator, for everyone) who already know
   // about the reduction and find the message noise (#19241). it hides only
   // the message; the reduction itself is unaffected.
   if (!module_context::reduceRemoteFilesystemOperations())
   {
      s_reducedFileOpsNoticeShown = false;
   }
   else if (!s_reducedFileOpsNoticeShown &&
            prefs::userPrefs().showReducedFileOperationsNotice())
   {
      std::string msg =
            "RStudio has reduced background file operations (such as file "
            "monitoring and code indexing) for this project to improve "
            "responsiveness on network or remote filesystems. You can change "
            "this in Tools -> Global Options -> General -> Advanced, or for "
            "this project in Project Options -> General.";

      Error error = r::exec::RFunction("base:::message", msg).call();
      if (error)
         LOG_ERROR(error);

      s_reducedFileOpsNoticeShown = true;
   }
}

void onFilesChanged(const std::vector<core::system::FileChangeEvent>& events)
{
   for (const core::system::FileChangeEvent& event : events)
   {
      // if the project file changed then sync its changes
      if (event.fileInfo().absolutePath() ==
         s_projectContext.file().getAbsolutePath())
      {
         // update project context
         syncProjectFileChanges();

         // fire event to client
         json::Object dataJson;
         dataJson["name"] = kUserPrefsProjectLayer;
         dataJson["values"] = s_projectContext.uiPrefs();
         ClientEvent event(client_events::kUserPrefsChanged, dataJson);
         module_context::enqueClientEvent(event);

         break;
      }
   }
}

void onMonitoringDisabled()
{
   // NOTE: if monitoring is disabled then we can't sync changes to the
   // project file -- we could poll for this however since it is only
   // a convenience to have these synced we don't do this
}

FilePath resolveProjectSwitch(const std::string& projectPath)
{
   FilePath projectFilePath;

   // clear any initial context settings which may be leftover
   // by a re-instantiation of rsession by desktop
   session::options().clearInitialContextSettings();

   // check for special "none" value (used for close project)
   if (projectPath == kProjectNone)
   {
      projectFilePath = FilePath();

      // flush the last project path so restarts won't put us back into
      // project context (see case 4015)
      projects::ProjectsSettings(options().userScratchPath()).
                                       setLastProjectPath(FilePath());
   }
   else
   {
      projectFilePath = module_context::resolveAliasedPath(projectPath);
   }

   return projectFilePath;
}


}  // anonymous namespace

void onClientInit(const json::Object& errorToSend)
{
   // enque the error
   if (!errorToSend.isEmpty())
   {
      ClientEvent event(client_events::kOpenProjectError, errorToSend);
      module_context::enqueClientEvent(event);
   }
}

void startup(const std::string& firstProjectPath)
{
   // register suspend handler
   using namespace module_context;
   addSuspendHandler(SuspendHandler(boost::bind(onSuspend, _2), onResume));

   // determine project file path
   FilePath projectFilePath;

   // alias some project context data
   projects::ProjectsSettings projSettings(options().userScratchPath());
   std::string nextSessionProject = projSettings.nextSessionProject();
   if (!firstProjectPath.empty())
      nextSessionProject = firstProjectPath;

   std::string switchToProject = projSettings.switchToProjectPath();
   FilePath lastProjectPath = projSettings.lastProjectPath();

   // check for explicit project none scope specified on the command line
   if (session::options().sessionScope().isProjectNone())
   {
      projectFilePath = resolveProjectSwitch(kProjectNone);
   }

   // check for explicit project none from the desktop via the initialProjectPath env var.
   // this is a new window alongside an existing session, so leave the last project path
   // alone: flushing it would stop the other window's project from being restored
   else if (session::options().initialProjectPath().getAbsolutePath() == kProjectNone)
   {
      projectFilePath = FilePath();
   }

   // check for explicit request for a project (file association or url based)
   else if (!session::options().initialProjectPath().isEmpty())
   {
      projectFilePath = session::options().initialProjectPath();
   }

   // see if there is a project path hard-wired for the next session
   // (this would be used for resuming of a suspended session)
   else if (!nextSessionProject.empty())
   {
      // reset next session project path so its a one shot deal
      projSettings.setNextSessionProject("");

      projectFilePath = resolveProjectSwitch(nextSessionProject);
   }

   // see if this is a project switch
   else if (!switchToProject.empty())
   {
      projectFilePath = resolveProjectSwitch(switchToProject);
   }

   // check for other working dir override (implies a launch of a file
   // but not of a project). this code path is here to prevent
   // the next code path from executing
   else if (!session::options().initialWorkingDirOverride().isEmpty())
   {
      projectFilePath = FilePath();
   }

   // check for restore last project
   else if (prefs::userPrefs().restoreLastProject() &&
            !lastProjectPath.isEmpty())
   {
      // get last project path
      projectFilePath = lastProjectPath;

      // reset it to empty so that we only attempt to load the "lastProject"
      // a single time (this will be reset to the path below after we
      // clear the s_projectContext.initialize)
      projSettings.setLastProjectPath(FilePath());
   }

   // else no active project for this session
   else
   {
      projectFilePath = FilePath();
   }

   // if we have a project file path then try to initialize the
   // project context (show a warning to the user if we can't)
   if (!projectFilePath.isEmpty())
   {
      std::string userErrMsg;
      Error error = s_projectContext.startup(projectFilePath, &userErrMsg);
      if (error)
      {
         // log the error
         error.addProperty("project-file", projectFilePath.getAbsolutePath());
         error.addProperty("user-msg", userErrMsg);
         LOG_ERROR(error);

         json::Object openProjectError;
         openProjectError["project"] = module_context::createAliasedPath(
                                                            projectFilePath);
         openProjectError["message"] = userErrMsg;

         module_context::events().onClientInit.connect(boost::bind(onClientInit, openProjectError));
      }
   }

   if (s_projectContext.hasProject())
   {
      Error error = overlay::ensureProjectIdForPath(s_projectContext.directory());
      if (error)
         LOG_ERROR(error);
   }

   core::FilePath sessionTmpDir(core::system::getenv(kSessionTmpDirEnvVar));
   core::FilePath ctxFile = sessionTmpDir.completeChildPath(system::username() + "-d.ctx");

   bool needsCtxFile = options().supportsProjectSharing();
   if (needsCtxFile)
      ctxFile.removeIfExists();

   if (options().sessionScope().empty())
   {
      // This is single-session mode where the project is discovered from last-project-path and other places
      // depending on how we are started. The server needs to know the project and session id for routing of
      // sharing events so that's stored in the "user-d.ctx" file.
      const core::r_util::ActiveSession& session = module_context::activeSession();
      core::r_util::ProjectId projectId = session::projectToProjectId(
               options().userScratchPath(),
               FilePath(options().getOverlayOption(kSessionSharedStoragePath)),
               module_context::createAliasedPath(projectFilePath.getParent()));
      s_projectId = projectId;

#ifndef _WIN32
      if (needsCtxFile)
      {
         std::string sessionId = session.id();
         std::string sessionCtxStr = projectId.userId() + projectId.id() + ":" + sessionId;
         core::writeStringToFile(ctxFile, sessionCtxStr);

         // This file is written by the session user and accessed by rserver so needs open read access
         ctxFile.changeFileMode(FileMode::USER_READ_WRITE_ALL_READ);
      }
#endif
   }
   else
   {
      // multi-session mode where the -p option specified the project, and it's discovered via the stream path
      // for project sharing events
      s_projectId = options().sessionScope().projectId();
   }

   overlay::onProjectStartup(s_projectContext, s_projectId);
}

SEXP rs_writeProjectFile(SEXP projectFilePathSEXP)
{
   std::string absolutePath = r::sexp::asString(projectFilePathSEXP);
   FilePath projectFilePath(absolutePath);

   Error error = r_util::writeProjectFile(
            projectFilePath,
            ProjectContext::buildDefaults(),
            ProjectContext::defaultConfig());

   if (error)
      r::exec::warning(error.asString());

   bool succeeded = error == Success();
   r::sexp::Protect protect;
   return r::sexp::create(succeeded, &protect);
}

SEXP rs_addFirstRunDoc(SEXP projectFileAbsolutePathSEXP, SEXP docRelativePathsSEXP)
{
   std::string projectFileAbsolutePath = r::sexp::asString(projectFileAbsolutePathSEXP);
   const FilePath projectFilePath(projectFileAbsolutePath);

   std::vector<std::string> docRelativePaths;
   bool success = r::sexp::fillVectorString(docRelativePathsSEXP, &docRelativePaths);
   if (!success)
      return R_NilValue;

   for (const std::string& path : docRelativePaths)
   {
      addFirstRunDoc(projectFilePath, path);
   }

   return R_NilValue;
}

SEXP rs_requestOpenProject(SEXP projectFileSEXP, SEXP newSessionSEXP)
{
   std::string projectFile = r::sexp::asString(projectFileSEXP);
   bool newSession = r::sexp::asLogical(newSessionSEXP);

   // opening projects in a new session is only supported in desktop, RSP
   if (newSession &&
       options().programMode() == kSessionProgramModeServer &&
       !options().multiSession())
   {
      newSession = false;
   }

   json::Object data;
   data["project_file"] = projectFile;
   data["new_session"] = newSession;

   ClientEvent event(client_events::kRequestOpenProject, data);
   module_context::enqueClientEvent(event);

   return R_NilValue;
}

Error initialize()
{
   // register R methods
   RS_REGISTER_CALL_METHOD(rs_writeProjectFile);
   RS_REGISTER_CALL_METHOD(rs_addFirstRunDoc);
   RS_REGISTER_CALL_METHOD(rs_requestOpenProject);

   // call project-context initialize
   Error error = s_projectContext.initialize();
   if (error)
      return error;

   // initialize project-level preferences
   error = prefs::initializeProjectPrefs();
   if (error)
      LOG_ERROR(error);

   // subscribe to file_monitor for project file changes
   projects::FileMonitorCallbacks cb;
   cb.onFilesChanged = onFilesChanged;
   cb.onMonitoringDisabled = onMonitoringDisabled;
   s_projectContext.subscribeToFileMonitor("", cb);

   // subscribe to quit/deferred init for setting last project path
   module_context::events().onQuit.connect(onQuit);
   module_context::events().afterSessionInitHook.connect(afterSessionInitHook);

   // reset switch to project path so it's a one shot deal; we only do this after successful init so
   // that we can retry a project switch if it doesn't get off the ground the first time
   projects::ProjectsSettings projSettings(options().userScratchPath());
   if (!projSettings.switchToProjectPath().empty())
   {
      projSettings.setSwitchToProjectPath("");
   }

   using boost::bind;
   using namespace module_context;
   ExecBlock initBlock;
   initBlock.addFunctions()
      (bind(registerRpcMethod, "validate_project_path", validateProjectPath))
      (bind(registerRpcMethod, "get_new_project_context", getNewProjectContext))
      (bind(registerRpcMethod, "get_project_file_path", getProjectFilePath))
      (bind(registerRpcMethod, "create_project", createProject))
      (bind(registerRpcMethod, "create_project_file", createProjectFile))
      (bind(registerRpcMethod, "read_project_options", readProjectOptions))
      (bind(registerRpcMethod, "write_project_options", writeProjectOptions))
      (bind(registerRpcMethod, "write_project_config", writeProjectConfigRpc))
      (bind(registerRpcMethod, "write_project_vcs_options", writeProjectVcsOptions))
      (bind(registerRpcMethod, "find_project_in_folder", findProjectInFolder))
   ;
   return initBlock.execute();
}

ProjectContext& projectContext()
{
   return s_projectContext;
}

core::r_util::ProjectId& projectId()
{
   return s_projectId;
}

void addFirstRunDocs(const FilePath& projectFilePath, const std::vector<std::string>& docs)
{
   FilePath scratchPath, sharedScratchPath;
   Error error = computeScratchPaths(
            projectFilePath,
            &scratchPath,
            &sharedScratchPath);
   
   if (error)
   {
      LOG_ERROR(error);
      return;
   }

   for (auto&& doc : docs)
   {
      addFirstRunDoc(scratchPath, doc);
   }
}


json::Array websiteOutputFormatsJson()
{
   json::Array formatsJson;
   if (projectContext().config().buildType == r_util::kBuildTypeWebsite)
   {
      std::vector<std::string> formats;

      Error error = r::exec::RFunction(".rs.getAllOutputFormats")
            .addParam(projectContext().buildTargetPath())
            .addParam(projectContext().defaultEncoding())
            .call(&formats);

      if (error)
         LOG_ERROR(error);

      formatsJson = json::toJsonArray(formats);
   }
   return formatsJson;
}

std::string resolveWrittenEditorTheme(const std::string& existingEditorTheme,
                                      const json::Object& configJson)
{
   auto it = configJson.find("editor_theme");
   if (it != configJson.end())
   {
      if ((*it).getValue().isString())
         return (*it).getValue().getString();

      // Present but not a string -- a malformed request or a client/server
      // mismatch. Preserve the existing value (as for a missing key), but log it
      // so this isn't indistinguishable from the normal key-omitted path.
      LOG_WARNING_MESSAGE("Ignoring non-string 'editor_theme' in project config; "
                          "preserving the existing value");
   }
   return existingEditorTheme;
}

boost::optional<bool> parseReduceRemoteFilesystemOperationsOverride(
      const std::string& prefsContents)
{
   json::Value value;
   Error error = value.parse(prefsContents);
   if (error)
   {
      // a corrupt or truncated local prefs file would otherwise silently drop
      // the user's explicit per-project setting; log it (matching the prefs
      // subsystem, e.g. PrefLayer::loadPrefs) so there is a breadcrumb.
      LOG_ERROR(error);
      return boost::none;
   }

   if (!value.isObject())
      return boost::none;

   const json::Object& localPrefs = value.getObject();
   auto it = localPrefs.find(kReduceRemoteFilesystemOperations);
   if (it != localPrefs.end() && (*it).getValue().isBool())
      return (*it).getValue().getBool();

   return boost::none;
}

bool resolveReduceRemoteFilesystemOperations(boost::optional<bool> localOverride,
                                             bool globalPref,
                                             bool remoteDetected)
{
   // an explicit per-project override always wins
   if (localOverride)
      return *localOverride;

   // when the global preference is disabled, never reduce
   if (!globalPref)
      return false;

   // otherwise (automatic): reduce only when the project lives on a remote
   // filesystem
   return remoteDetected;
}

} // namespace projects
} // namespace session
} // namespace rstudio
