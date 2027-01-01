# Contributing to TX

TX is a Windows app. Build it on Windows. Build the Linux helper in WSL.

## Build and test

Install Node, Rust with the MSVC toolchain, Visual Studio C++ build tools, Git and WebView2.

In WSL, install the musl package named in [DEVELOPMENT.md](docs/DEVELOPMENT.md). Then run:

```sh
bash scripts/build-wsl-helper.sh
```

In the Windows checkout:

```sh
npm ci
npm run build
npx playwright install chromium
npm run test:ui
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --locked
```

The [build guide](docs/DEVELOPMENT.md) has the rest.

## One change per pull request

Put one change in each pull request. Say what you changed and how you tested it.

## Security faults

Do not open a public issue for a security fault. Follow [SECURITY.md](SECURITY.md).
