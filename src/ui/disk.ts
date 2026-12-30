// Before opening a disk: stop writing to it, and where to find it.
import { block, command, h3, p, row } from "./dom.ts";
import type { Sheet } from "./panel.ts";

const LIST_WSL =
  'Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss | ForEach-Object { $_.GetValue("DistributionName") + "  " + $_.GetValue("BasePath") }';
const READER = "https://galaxy-ghost.github.io/afterimage/afterimage.mjs";

export function diskSheet(choose: () => void): Sheet {
  return {
    kind: "disk",
    above: "Open my disk",
    title: "First, stop writing to it.",
    body: [
      p(
        "Every new file can land on a deleted one. Do not build, install or download anything on that disk until you have your files.",
      ),
      h3("WSL"),
      p("Shut it down in PowerShell. Closing the window is not enough."),
      command("wsl --shutdown"),
      p("The disk is a file called ext4.vhdx. This lists the folder it is in, for each distribution:"),
      command(LIST_WSL),
      h3("Docker Desktop"),
      p("Quit Docker Desktop first. The disk is this file:"),
      command("%LOCALAPPDATA%\\Docker\\wsl\\disk\\docker_data.vhdx"),
      row(block("Choose the disk file", "main", choose)),
      p("You can also drop the file anywhere on this page. A raw image of an ext4 partition works too."),
      h3("Linux"),
      p(
        "Run this in a terminal. It works from memory, so it writes nothing to the disk, and it opens this page on your own machine. Put your partition in place of sdXN.",
      ),
      command("cd /dev/shm"),
      command(`curl -LO ${READER}`),
      command("sudo node afterimage.mjs /dev/sdXN"),
      p(
        "Afterimage only reads. Nothing is uploaded. The drives of Macs (APFS) and of Windows itself (NTFS) are not supported.",
        "soft",
      ),
    ],
  };
}
