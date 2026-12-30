/** electron-builder settings. scripts/package.mjs sets the environment: ARTEX_STAGE (the server, interface and native
 *  modules, laid out as resources/artex-app), ARTEX_OUT (the output folder) and, for updates, ARTEX_UPDATE_URL (where the
 *  installed apps look for new versions). Built on the platform it is for: Windows x64 (an NSIS installer) or macOS
 *  arm64 (a .dmg, plus the .zip electron-updater lists). Not signed with a certificate: the Mac app is ad-hoc signed,
 *  which Apple Silicon needs to run it at all; users allow it once under Privacy & Security > Open Anyway
 *  (docs/install-mac.md). */
const path = require('node:path')
const url = process.env.ARTEX_UPDATE_URL
const mac = process.platform === 'darwin'
module.exports = {
  appId: 'studio.artex.desktop',
  productName: 'Artex',
  directories: { output: process.env.ARTEX_OUT, buildResources: 'build' },
  // The server, interface and native modules go in as plain files: resources/artex-app. The modules are a separate
  // entry because a node_modules folder inside an entry is left out.
  files: ['main.cjs', 'preload.cjs', 'updates.cjs', 'icon.ico', 'package.json'],
  extraResources: [
    { from: process.env.ARTEX_STAGE, to: 'artex-app' },
    { from: path.join(process.env.ARTEX_STAGE ?? '', 'node_modules'), to: 'artex-app/node_modules' },
  ],
  artifactName: 'Artex-${version}-Setup.${ext}',
  asar: true,
  win: { target: [{ target: 'nsis', arch: ['x64'] }], icon: 'build/icon.ico', signExecutable: false },
  mac: {
    target: [{ target: 'dmg', arch: ['arm64'] }, { target: 'zip', arch: ['arm64'] }],
    artifactName: 'Artex-${version}-${arch}.${ext}',
    icon: 'build/icon.png',
    category: 'public.app-category.graphics-design',
    identity: '-',
    hardenedRuntime: false,
  },
  dmg: { title: 'Artex ${version}' },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowToChangeInstallationDirectory: false,
    deleteAppDataOnUninstall: false,
    runAfterFinish: true,
    shortcutName: 'Artex',
    include: 'installer.nsh',
  },
  // On a Mac the documents take the app's icon (an .icns of their own would be needed otherwise).
  fileAssociations: [{ ext: 'artex', name: 'Artex project', description: 'Artex project', role: 'Editor', ...(mac ? {} : { icon: 'build/icon.ico' }) }],
  ...(url ? { publish: [{ provider: 'generic', url }] } : {}),
}
