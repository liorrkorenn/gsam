# Contributing

Thanks for helping. Most contributions are one of two things: a recipe for an addon, or a change to GSAM itself.

## Add or fix a recipe

1. Write `recipes/<game>/<id>.json`. The [existing recipes](recipes) are good examples, and [src/data/recipe.ts](src/data/recipe.ts) describes every field.
2. Run `npm test`. It checks every recipe.
3. Try it on a test server, as described below.
4. Open a pull request.

A maintainer checks that the recipe points to the real repo. Nobody checks the addon's code, so don't describe an addon as safe or approved.

## Change GSAM

You need Node 24 or newer.

```sh
npm install
```

| Command | What it does |
|---|---|
| `npm test` | Runs all tests |
| `npm run lint` | Checks the code and its formatting |
| `npm run format` | Fixes the formatting |
| `npm run typecheck` | Checks the types |
| `npm run build` | Builds `dist/` |
| `npm run index` | Builds the addon list, `dist/index.json`, from your local recipes |

GitHub runs the tests, the lint, the types and the build on Linux and Windows for every pull request.

### Try your changes

Build GSAM and the addon list:

```sh
npm run build
npm run index
```

Point GSAM to that list, with the full path. On Linux:

```sh
export GSAM_REGISTRY=/path/to/gsam/dist/index.json
```

In PowerShell:

```powershell
$env:GSAM_REGISTRY = "C:\path\to\gsam\dist\index.json"
```

Then run GSAM in a server folder. Use a copy of a real server to see if addons load. To only try GSAM itself, a folder with an empty `server.cfg` and an empty `resources/` folder is enough:

```sh
node /path/to/gsam/dist/cli.js init
node /path/to/gsam/dist/cli.js add ox_lib
```

### How we write code

- **Start with a failing test** when you fix a bug. Add a case to an existing test if one fits.
- **Never risk an admin's files.** Change server files only through `Change`, so that all of it can be undone.
- **Use what Node or an installed package already does** before writing a helper or adding a package.
- **Throw a `GsamError`** for problems an admin can act on, and say what to do next. Any other error is shown as a bug in GSAM.
- **Comments say why**, not what the code already says. Exported code gets a `/** */` comment when its name doesn't tell everything.
- **Write messages in plain, short sentences.** Many admins don't have English as their first language.

## Release a version

For maintainers. On an up-to-date `main` without uncommitted changes, run:

```sh
npm version minor    # or patch, or major
git push --follow-tags
```

This changes the version in `package.json`, commits it, and pushes a tag such as `v0.2.0`. [release.yml](.github/workflows/release.yml) then runs all checks on Linux and Windows and publishes that version to npm. It stops if a check fails, or if the tag and `package.json` have different versions.

### The first release

npm can only connect to this repo once the package exists, so publish the first version by hand:

1. Make the GitHub repo public.
2. Remove `"private": true` from `package.json`. Until then, npm refuses to publish.
3. Run `npm login` and `npm publish`. Don't push a tag for this version, because it's already published.
4. Change the install steps in the README to `npm install -g gsam`.

Then connect npm to the repo. Do this shortly before the second release, because npm drops the connection if nothing is published within two days. In the settings of the package on npmjs.com, add a trusted publisher for GitHub Actions:

| Field | Value |
|---|---|
| Organization or user | `liorrkorenn` |
| Repository | `gsam` |
| Workflow filename | `release.yml` |
| Allowed actions | `npm publish` |

After that, no npm password or token is needed, and none is stored on GitHub.

## License

By contributing, you agree that your work is shared under GSAM's [license](LICENSE): MIT with the Commons Clause.
