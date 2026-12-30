# Installing Artex on a Mac

Artex runs on Macs with Apple silicon (M1 or later; Apple menu > About This Mac shows the chip). It is not signed
with an Apple Developer ID, so macOS asks you to allow it once. After that it updates itself.

## Install (once)

1. Download `Artex-x.y.z-arm64.dmg` from the [newest release](https://github.com/MatrixRex/Artex/releases/latest).
2. Open the `.dmg` and drag **Artex** onto **Applications**. Always open Artex from Applications, never from the
   `.dmg` or Downloads. Started from anywhere else, macOS runs it from a temporary read-only copy and it cannot
   update itself.
3. Eject the `.dmg` (the eject button next to it in Finder's sidebar).
4. Double-click **Artex** in Applications. macOS says it "could not verify Artex is free of malware". Click
   **Done**, not Move to Trash.
5. Open **System Settings > Privacy & Security** and scroll down to **Security**. Next to "Artex was blocked to
   protect your Mac", click **Open Anyway**, enter your password, then click **Open Anyway** again in the dialog.
   Do this within an hour of step 4. After that the button goes away, and you repeat step 4 to bring it back.

Artex now opens like any other app.

Right-click > Open no longer works for this since macOS 15 (Sequoia). Use Privacy & Security as above.

### If it doesn't open

- **No Open Anyway button:** check that **Allow applications from** (same page) is set to **App Store & Known
  Developers**, double-click Artex again, and go back to Privacy & Security straight away.
- **"Artex is damaged and can't be opened":** open **Terminal** (in Applications > Utilities), paste this and press
  Return, then open Artex again:

  ```bash
  xattr -cr /Applications/Artex.app
  ```

## Updates

Artex checks for a new version when it starts and every 4 hours.

1. "Artex x.y.z is available": click **Update**. It downloads in the background.
2. When the download is done and no jobs are running, Artex asks to restart. Click **Restart now**. Artex quits,
   replaces itself in Applications and opens again on the new version. There is no `.dmg` to drag and no second Open
   Anyway.
3. **The first update only:** macOS may say "Artex was prevented from modifying apps on your Mac". Open
   **System Settings > Privacy & Security > App Management**, turn **Artex** on, and choose Update again.

If Artex cannot replace itself (it is not in Applications, or your account cannot change Applications), it downloads
the `.dmg` and opens it instead. Drag Artex into Applications, choose **Replace**, and open it again.

A version marked as required has to be installed before Artex starts. It updates the same way, before the project
opens.

After an update, macOS may ask again for permissions it asked about before, such as access to a folder. Allow them as
before.
