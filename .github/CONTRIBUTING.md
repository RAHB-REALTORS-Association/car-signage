# Contributing to CAR Signage

Please open an issue for a bug or proposed feature, then submit a focused pull request against `main`. Include the problem, the resulting behavior, and how you verified it. Support and review depend on maintainer availability.

## Local checks

Use Node.js 22.13 or later. See the [README](../README.md) for setup and configuration.

```sh
npm ci
npm run lint
npm test
```

For rendering or export changes, generate a representative sign in each style, open the 3MF in Bambu Studio, and check the layout and extruder assignments. Verify the Docker build when changing deployment or build behavior.

Keep `package-lock.json` in sync with dependency changes. Update documentation when behavior or configuration changes.

## Data and security

Use fictional names in examples and screenshots. Do not commit staff name lists, generated 3MF or G-code files, credentials, or proprietary font files. Use synthetic data and redact logs and screenshots. Report vulnerabilities privately using the [security policy](SECURITY.md).

## Community and license

Follow the [code of conduct](CODE_OF_CONDUCT.md). Contributions are provided under the repository's [MIT License](../LICENSE).
