# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)

## What is signed

Only the Windows installer `ValdotPDF-Setup-<version>.exe`, built from this repository. Each release is built by the [Build workflow](.github/workflows/build.yml) on GitHub Actions from a version tag (`v<version>`), never on a personal computer. The workflow sends the installer to SignPath, a maintainer approves the signing request, and the signed installer is attached to the [GitHub release](https://github.com/felicidad126/ValdotPDF/releases) for that tag.

The build script and CI configuration are part of this repository, so anyone can check how a signed file was made. Third-party components bundled in the app (listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)) are open source and are not signed by this project.

## Team roles

| Role | Members |
|---|---|
| Committers and reviewers | [@felicidad126](https://github.com/felicidad126) |
| Approvers | [@felicidad126](https://github.com/felicidad126) |

- **Committers** may change the source without further review.
- **Reviewers** review every change from anyone else (pull requests) before it is merged.
- **Approvers** approve each signing request in SignPath, after checking that it comes from a release tag built by the workflow above.

All team members use multi-factor authentication for GitHub and SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

In detail:

- PDFs, markups, text recognition (OCR) and exports all stay on your computer. OCR runs locally with the bundled English model.
- **Update check:** only when you choose *Help > Check for updates…*, or when you agree to automatic checks (asked the first time the app opens, changeable any time under *Help > Check for updates automatically*), ValdotPDF sends one request to the GitHub API (`api.github.com`) to read the latest release number. The request carries no information about you or your documents; GitHub receives what any web request carries, such as your IP address, under [GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).
- Links you click in the app (Releases page, source code) open in your web browser.

## Reporting a problem

If you believe a file signed for this project is malicious or was not built from this repository, open an [issue](https://github.com/felicidad126/ValdotPDF/issues) or contact SignPath at support@signpath.io.
