# Contributing

This project will welcome contributions and suggestions in the near future.

Once this project is ready to welcome contributions and suggestions:  Most contributions require you to agree to a
Contributor License Agreement (CLA) declaring that you have the right to, and actually do, grant us
the rights to use your contribution. For details, visit <https://cla.opensource.microsoft.com>.

When you submit a pull request, a CLA bot will automatically determine whether you need to provide
a CLA and decorate the PR appropriately (e.g., status check, comment). Simply follow the instructions
provided by the bot. You will only need to do this once across all repos using our CLA.

## Setting Up Local Dev Environment

Windows, macOS or Linux:

- [Node.js 22.12.0 or later](https://nodejs.org/en/download/)
- gulp CLI: ```npm install -g gulp-cli```
- [git](https://git-scm.com/downloads)
- [VS Code](https://code.visualstudio.com/Download) or your different favorite editor
- recommended VSCode extensions:
  - [EditorConfig for VS Code (editorconfig.editorconfig)](https://github.com/editorconfig/editorconfig-vscode)
  - [ESLint (dbaeumer.vscode-eslint)](https://github.com/Microsoft/vscode-eslint)
  - [GitLens (eamodio.gitlens)](https://github.com/eamodio/vscode-gitlens)
  - [markdownlint (davidanson.vscode-markdownlint)](https://github.com/DavidAnson/vscode-markdownlint)
- TEMPORARY:
  - Create a PAT for the Azure DevOps org ```msazure``` with scope: package(read) and add it as local environment variable.
  ```Powershell
  [Environment]::SetEnvironmentVariable('AZ_DevOps_Read_PAT', '<yourPAT>', [EnvironmentVariableTarget]::User)
  ```

## Dependency Overrides

The `axios` override pins version `1.22.0` to fix [CVE-2026-144616](https://github.com/microsoft/powerplatform-vscode/security/dependabot/370).
Keep it until `@fluidframework/server-services-client` requires Axios `1.22.0` or later.

The `semver` overrides require patched versions on each existing major release line (`5.7.3`, `6.3.2`, and `7.8.6`) to fix [CVE-2026-137201](https://github.com/microsoft/powerplatform-vscode/security/dependabot/364) without changing consumers' major versions.
Keep them until upstream ranges exclude vulnerable releases, including the exact version pinned by `release-it`.

The `css-what` override requires `8.1.0` to fix [CVE-2026-141401](https://github.com/microsoft/powerplatform-vscode/security/dependabot/361). Keep it until `css-select` requires a patched version.

The `domutils` override sets a minimum of `4.1.2` to include the fix for [CVE-2026-145168](https://github.com/microsoft/powerplatform-vscode/security/dependabot/368) and the [updated HTML serializer](https://github.com/fb55/domutils/releases/tag/v4.1.2).
The default adapter in `css-select` 5 and the Cheerio version used by VSCE 3 both call `domutils.isTag`, which `domutils` 4 removed.
VSCE 4 uses `parse5` instead of Cheerio. For localization, we override the `css-select` dependency of `node-html-parser` with [version 7](https://github.com/fb55/css-select/releases/tag/v7.0.0). Node.js 22.12.0 or later can load these ES modules from CommonJS.
Remove the `css-select` and `domutils` overrides when the localization tool requires compatible, patched versions.

The `morgan` override pins version `1.12.0` to fix [CVE-2026-15603](https://github.com/expressjs/morgan/security/advisories/GHSA-jxfw-x594-9x9m) in the `@vscode/test-web` -> `koa-morgan` dependency chain.
Keep this override until the upstream dependency ranges exclude Morgan versions below `1.12.0`.

The `cross-spawn` overrides keep versions 6 and 7 on their patched release lines (`6.0.10` and `7.1.2`) to fix Windows command and argument injection, including the follow-up quoting and batch-path fixes.

The `$glob` and `$minimatch` overrides use the direct dependency ranges for `glob` and modern `minimatch` consumers.
These updates fix child matching in `glob` ([CVE-2026-162270](https://github.com/microsoft/powerplatform-vscode/security/dependabot/377)) and cache handling in `minimatch` ([CVE-2026-162249](https://github.com/microsoft/powerplatform-vscode/security/dependabot/373), [CVE-2026-162211](https://github.com/microsoft/powerplatform-vscode/security/dependabot/374), and [CVE-2026-162209](https://github.com/microsoft/powerplatform-vscode/security/dependabot/378)).
Keep `brace-expansion` 1.x at `1.1.22` or later for `minimatch` 3, which calls the CommonJS export directly.
`minimatch` 11 uses the named `expand` export from `brace-expansion` 5 instead.

The `ws` override requires `8.23.4` or later on the 8.x release line for frame parsing and decompression fixes ([CVE-2026-162253](https://github.com/microsoft/powerplatform-vscode/security/dependabot/375), [CVE-2026-162252](https://github.com/microsoft/powerplatform-vscode/security/dependabot/376), [CVE-2026-162251](https://github.com/microsoft/powerplatform-vscode/security/dependabot/379), and [CVE-2026-162250](https://github.com/microsoft/powerplatform-vscode/security/dependabot/380)).
The `js-yaml` override requires `4.3.3` or later on the 4.x release line to limit resource use when parsing YAML keys ([CVE-2026-162278](https://github.com/microsoft/powerplatform-vscode/security/dependabot/372)).
The `terser` override requires `5.51.3` to exclude versions affected by CVE-2026-140012.
Keep these overrides until the upstream dependency ranges exclude the affected versions.

The `@microsoft/generator-powerpages` override upgrades its transitive `yeoman-generator` dependency to `^10.6.0`, which drops `pacote` (removing all `tar` `< 8.0.2` alerts such as [CVE-2026-140240](https://github.com/microsoft/powerplatform-vscode/security/dependabot/342)) and `shelljs` (removing `glob` 7).
This override is safe in this repository because the extension only bundles `@microsoft/generator-powerpages/context` (which requires only `js-yaml` and `path`); runtime Yeoman generator execution installs `@microsoft/generator-powerpages` separately in VS Code global storage via `GeneratorAcquisition`.
Keep this override until `@microsoft/generator-powerpages` updates or removes its `yeoman-generator` 5 dependency.

## Build and Run

Clone, restore modules, build and run:

```bash
git clone https://github.com/microsoft/powerplatform-vscode.git pp-vscode
cd pp-vscode
npm ci
gulp ci
```

Open the local repository as folder in VS Code. To locally debug the extension, select the "Launch VSCode Extension" from the run/debug configurations and hit <F5>
