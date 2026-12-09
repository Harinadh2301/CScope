# Publishing CScope

The extension publishes from GitHub Actions using Visual Studio Marketplace Trusted Publishing. No publishing token is stored in the repository.

## One-time publisher setup

1. Sign in at [Visual Studio Marketplace publisher management](https://marketplace.visualstudio.com/manage).
2. Create or select publisher ID `cscope-dev`, which must match `publisher` in `package.json`.
3. Open the publisher's **Trusted Publishing** settings and create a policy with:
   - Repository owner: `Harinadh2301`
   - Repository: `CScope`
   - Workflow: `publish.yml`
   - Environment: leave empty (the workflow does not use a GitHub environment)

## Release a version

1. Update `version` in `package.json` and the root version in `package-lock.json`.
2. Commit and push the change to `main`.
3. Create and push a matching version tag, for example:

   ```sh
   git tag v0.1.46
   git push origin v0.1.46
   ```

The tag starts the publish workflow. It installs dependencies, runs the tests, then publishes the version from `package.json`. The tag version and package version must match. The first publication still requires a valid publisher account and a Trusted Publishing policy for this exact repository and workflow.
