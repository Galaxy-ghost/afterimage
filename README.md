<p align="center">
  <a href="https://galaxy-ghost.github.io/afterimage/">
    <img src="docs/afterimage.webp" alt="A white page. A clock reads 14:01:47 and the page is empty. The clock goes back one second to 14:01:46 and the names of 713 deleted files fill the page in blue, green and red. The largest name is letters/to-dad.md." width="100%">
  </a>
</p>

<h1 align="center">What did rm -rf leave on your disk?</h1>

<p align="center">
  <a href="https://galaxy-ghost.github.io/afterimage/"><b>Open Afterimage</b></a> · <a href="README.zh-CN.md">中文</a>
</p>

`rm -rf` removes the names of your files. The contents stay on the disk until something writes over them, and the ext4 journal keeps old copies of the folders. Afterimage reads the journal, goes back to the last moment before the deletion, and saves the files with their folders, dates and permissions. If you deleted a Git repository, it checks the files against Git's own checksums.

It opens the `ext4.vhdx` of WSL, the `docker_data.vhdx` of Docker Desktop and images of ext4 partitions. It runs in your browser, uploads nothing and never writes to the disk it reads. It is free and has no account.

The page has a demo disk, so you can try it before you need it.

## If you have just deleted something

Stop writing to that disk. Every new file can land on a deleted one.

**WSL.** Close your work and run `wsl --shutdown` in PowerShell. Then open [the page](https://galaxy-ghost.github.io/afterimage/) and drop `ext4.vhdx` on it. This command prints the folder of each distribution:

```powershell
Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss | ForEach-Object { $_.GetValue("DistributionName") + "  " + $_.GetValue("BasePath") }
```

**Docker Desktop.** Quit it, run `wsl --shutdown`, and drop `%LOCALAPPDATA%\Docker\wsl\disk\docker_data.vhdx` on the page.

**Linux.** A browser cannot read a partition, so a small local reader does it. You need Node 22.18 or newer. These commands keep the reader in memory and write nothing to the disk. Replace `sdXN` with your partition.

```sh
cd /dev/shm
curl -LO https://galaxy-ghost.github.io/afterimage/afterimage.mjs
sudo node afterimage.mjs /dev/sdXN
```

It prints a link that works once, on the same computer. If the partition holds your running system, shut the computer down and do this from a live USB stick.

Save the archive to a different disk.

## What came back in my tests

I deleted folders with `rm -rf` on real kernels and compared every file with a hash that I had taken before. "Identical" means every byte is the same.

| Disk | What happened | Identical files |
| ---- | ------------- | --------------- |
| WSL 3.0.5, Ubuntu 24.04 | New files, WSL shut down a few seconds after the deletion | 587 of 587 |
| The same | Files from an earlier session, deleted right after a restart | 586 of 587 |
| The same | More than 2 GB of new files written after the deletion | 0 of 587 |
| Linux 6.12 | New files | 1,188 of 1,188 |
| The same | Two Git projects in use, with commits and uncommitted work | 1,242 of 1,242 |
| The same | Files two days old, read once before the deletion | 1,139 of 1,188 |
| The same | The projects in use, and other files copied after the deletion | 1,228 of 1,242 |

The third row is why you should stop writing first. WSL mounts its disk with `discard`, and the `.vhdx` still held the old bytes in these tests.

Afterimage never called a wrong file whole on these disks. I have not tested a disk from Docker Desktop. It uses the same two formats.

## What does not come back

- Files in folders that nothing had touched since the journal began. The journal holds up to 1 GB on a large disk and writes over its oldest part.
- Deleted blocks that the disk has erased. On an SSD in a Linux computer that happens at once with the `discard` mount option, or once a week on distributions that run `fstrim`. In my tests both left nothing but empty files.
- The last edits, up to about 40 seconds before the deletion. Linux keeps new data in memory before it writes it. Afterimage marks these files.
- The name of the outermost folder you deleted. Its place on the disk is known, and you can type the name.

Afterimage does not read Btrfs, XFS, NTFS or APFS.

## How sure it is

Afterimage says what it knows about each file.

| Label | Meaning |
| ----- | ------- |
| Matches Git | The bytes have the checksum that Git recorded |
| Looks whole | Nothing on the disk shows that another file used the space, but there is no checksum to confirm it |
| Check the end | The file was saved seconds before it was deleted, so the last edit may be missing |
| From Git history | The file on the disk is damaged, and this is the last version that was staged or committed |
| Damaged | Some of the space was used again. Those parts are zeros in the saved file |
| Name only | The name survived and the contents did not |

The archive contains a file called `AFTERIMAGE.txt` that lists every file you should look at again.

## How to read the wall

The wall is your deleted folder tree, written in its own file names. The file you saved last is in the middle, and older work is further out. Each colour is one top folder. Folders that tools make, such as `node_modules`, shrink to one name with a count. Click a name to read the file.

The strip below holds the moments that the journal recorded. Drag it to go back in time. When you save, a name turns black once its file is in the archive.

The first page asks you to look at a dot for 12 seconds. The letters are amber on violet, so when they turn grey your eye adds a colour that is not on the screen. A deleted file stays on a disk in a similar way. You can skip it.

## Other tools

If Afterimage does not find your file, try these. All of them are free, and I ran them on the same four Linux disks.

- Two forks of ext4magic, by [nurfed1](https://github.com/nurfed1/ext4magic) and [haturatu](https://github.com/haturatu/ext4magic), found as much as Afterimage on the two easier disks. You compile them and run them as root. They do not open `.vhdx` files.
- [R-Linux](https://www.r-studio.com/free-linux-recovery/) has a graphical interface and found almost as much on those two disks.
- [PhotoRec](https://www.cgsecurity.org/wiki/PhotoRec) finds files by their contents, without names. It can help when the journal has nothing.

## Run it yourself

```sh
npm install
npm run dev
```

| Folder | Content |
| ------ | ------- |
| `src/core` | Reads VHDX, ext4, the journal and Git objects |
| `src/model` | The folder tree at one moment |
| `src/save` | Writes the tar archive |
| `src/wall` | Sets the names on the GPU |
| `src/ui` | The page |
| `cli` | The local reader for Linux |

If Afterimage calls a file whole and it is not, please [open an issue](https://github.com/Galaxy-ghost/afterimage/issues/new). Say which system the disk came from and what the page showed. Do not attach your disk.

Before you send a pull request, run `npm run lint` and `npm run build`.

## Licence

The code is under the [AGPL 3.0](LICENSE). The fonts are [Roboto Flex](https://github.com/googlefonts/roboto-flex), [Atkinson Hyperlegible Next](https://github.com/googlefonts/atkinson-hyperlegible-next) and [Atkinson Hyperlegible Mono](https://github.com/googlefonts/atkinson-hyperlegible-next-mono), under the SIL Open Font License. The font licences are in `public/fonts`.
