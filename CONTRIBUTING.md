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

The `semver` overrides require patched versions on each existing major release line (`5.7.3`, `6.3.2`, and `7.8.6`) to fix [CVE-2026-137201](https://github.com/microsoft/powerplatform-vscode/security/dependabot/364) without changing consumers' major versions.
Keep them until upstream ranges exclude vulnerable releases, including the exact version pinned by `release-it`.

The `css-what` override requires `8.1.0` to fix [CVE-2026-141401](https://github.com/microsoft/powerplatform-vscode/security/dependabot/361) through `cheerio-select` and `css-select`.
Version 8 is ESM-only; CommonJS consumers use the synchronous ESM support available in the required Node.js version, 22.12.0 or later.
Keep this override until both consumers require a patched version.

The `morgan` override pins version `1.12.0` to fix [CVE-2026-15603](https://github.com/expressjs/morgan/security/advisories/GHSA-jxfw-x594-9x9m) in the `@vscode/test-web` -> `koa-morgan` dependency chain.
Keep this override until the upstream dependency ranges exclude Morgan versions below `1.12.0`.

The `cross-spawn` overrides keep versions 6 and 7 on their patched release lines (`6.0.10` and `7.1.2`) to fix Windows command and argument injection, including the follow-up quoting and batch-path fixes.
The existing modern `glob` and `minimatch` overrides require `14.0.7` and `11.0.9`, respectively, to include the ignore-pattern and resource-exhaustion fixes and subsequent bug fixes.
Keep these overrides until the upstream dependency ranges exclude the affected versions.
Legacy `glob` 7 and 8 copies remain affected by the ignore-pattern advisory.
They cannot be replaced with `glob` 14 overrides because callers depend on the removed callback and stream APIs.

The `ws` and `terser` overrides require `8.23.0` and `5.51.3` to exclude versions affected by CVE-2026-140009 and CVE-2026-140012.
Keep them until the upstream dependency ranges exclude the affected versions.

The `tar` override requires `7.5.24` to reject non-finite PAX sizes while preserving the Node.js stream API used by `pacote` and `node-gyp`.
Other `tar` Dependabot alerts require `tar` 8, which removes that API.
Do not force `tar` 8 until compatible versions of both consumers are released; track the migrations in [npm/pacote#550](https://github.com/npm/pacote/pull/550) and [nodejs/node-gyp#3396](https://github.com/nodejs/node-gyp/pull/3396).

## Build and Run

Clone, restore modules, build and run:

```bash
git clone https://github.com/microsoft/powerplatform-vscode.git pp-vscode
cd pp-vscode
npm ci
gulp ci
```

Open the local repository as folder in VS Code. To locally debug the extension, select the "Launch VSCode Extension" from the run/debug configurations and hit <F5>
