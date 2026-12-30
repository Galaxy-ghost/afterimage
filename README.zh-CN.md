<p align="center">
  <a href="https://galaxy-ghost.github.io/afterimage/">
    <img src="docs/afterimage.webp" alt="白色页面，时钟显示 14:01:47，页面是空的。时钟退回一秒到 14:01:46，713 个已删除文件的名字以蓝、绿、红三色铺满页面。最大的名字是 letters/to-dad.md。" width="100%">
  </a>
</p>

<h1 align="center">rm -rf 之后，磁盘上还剩什么？</h1>

<p align="center">
  <a href="https://galaxy-ghost.github.io/afterimage/"><b>打开 Afterimage</b></a> · <a href="README.md">English</a>
</p>

`rm -rf` 删掉的是文件名。内容还留在磁盘上，直到别的数据写到同一处，而 ext4 的日志里存着文件夹的旧副本。Afterimage 读这份日志，回到删除前的最后一刻，把文件连同文件夹、日期和权限一起存出来。如果删掉的是 Git 仓库，它会用 Git 自己的校验和逐个核对文件。

它能打开 WSL 的 `ext4.vhdx`、Docker Desktop 的 `docker_data.vhdx` 和 ext4 分区的镜像。它在浏览器里运行，不上传任何内容，也从不写入它读的磁盘。免费，不用注册。

页面里有一块演示盘，用不着的时候也可以先试试。

## 如果你刚刚误删了文件

先别再往那块盘里写东西。每个新文件都可能盖住一个删掉的文件。

**WSL。** 收好手头的工作，在 PowerShell 里运行 `wsl --shutdown`，再打开[页面](https://galaxy-ghost.github.io/afterimage/)，把 `ext4.vhdx` 拖进去。这条命令会列出每个发行版所在的文件夹：

```powershell
Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss | ForEach-Object { $_.GetValue("DistributionName") + "  " + $_.GetValue("BasePath") }
```

**Docker Desktop。** 先退出它，再运行 `wsl --shutdown`，把 `%LOCALAPPDATA%\Docker\wsl\disk\docker_data.vhdx` 拖进页面。

**Linux。** 浏览器读不了分区，所以由一个本地小程序来读。需要 Node 22.18 或更高版本。下面的命令把程序放在内存里，不会往磁盘写任何东西。把 `sdXN` 换成你的分区。

```sh
cd /dev/shm
curl -LO https://galaxy-ghost.github.io/afterimage/afterimage.mjs
sudo node afterimage.mjs /dev/sdXN
```

它会给出一个只能用一次的链接，只在这台电脑上有效。如果分区里装着正在运行的系统，请关机，用 Live U 盘启动后再操作。

存出来的归档请放到另一块盘。

## 实测能找回多少

我在真实内核上用 `rm -rf` 删除文件夹，再把每个文件和删除前算好的哈希比对。“一致”指每个字节都相同。

| 磁盘 | 发生了什么 | 一致的文件 |
| ---- | ---------- | ---------- |
| WSL 3.0.5，Ubuntu 24.04 | 新建的文件，删除几秒后关闭 WSL | 587 个中的 587 个 |
| 同上 | 上一次启动时建的文件，重启后马上删除 | 587 个中的 586 个 |
| 同上 | 删除后又写了 2 GB 以上的新文件 | 587 个中的 0 个 |
| Linux 6.12 | 新建的文件 | 1,188 个中的 1,188 个 |
| 同上 | 两个正在使用的 Git 项目，有提交，也有没提交的修改 | 1,242 个中的 1,242 个 |
| 同上 | 两天前的文件，删除前读过一遍 | 1,188 个中的 1,139 个 |
| 同上 | 正在使用的项目，删除后又复制了别的文件 | 1,242 个中的 1,228 个 |

第三行说明了为什么要先停止写入。WSL 挂载磁盘时带 `discard`，但在这些测试里，`.vhdx` 仍然保留着旧数据。

在这些盘上，Afterimage 没有把任何一个错误的文件说成完整的。我没有测过 Docker Desktop 的磁盘，它用的是同样的两种格式。

## 哪些找不回来

- 从日志开始记录到现在，所在文件夹一直没人碰过的文件。大磁盘的日志最多 1 GB，写满后会从最旧的部分开始覆盖。
- 磁盘已经清空的块。Linux 电脑上的 SSD，如果挂载时带 `discard`，删除后立刻清空；发行版若运行 `fstrim`，每周清空一次。我测过这两种情况，都只剩空文件。
- 删除前约 40 秒内的最后几次修改。Linux 会先把新数据留在内存里，过一会儿才写盘。Afterimage 会标出这些文件。
- 被删的最外层文件夹的名字。它原来的位置是知道的，名字可以自己填。

Afterimage 不读 Btrfs、XFS、NTFS 和 APFS。

## 它有多大把握

Afterimage 会写明它对每个文件知道些什么。

| 标签 | 含义 |
| ---- | ---- |
| Matches Git | 内容的校验和与 Git 记录的一致 |
| Looks whole | 磁盘上没有迹象表明别的文件用过这些空间，但没有校验和可以证明 |
| Check the end | 文件在删除前几秒刚保存过，最后一次修改可能不在 |
| From Git history | 磁盘上的文件已损坏，这是最后一次暂存或提交的版本 |
| Damaged | 部分空间已被占用。存出来的文件里，这些部分是零 |
| Name only | 名字还在，内容没了 |

归档里有一个 `AFTERIMAGE.txt`，列出每个需要你再看一眼的文件。

## 怎么看这面墙

这面墙就是你删掉的文件夹树，用它自己的文件名排成。最后保存的文件在正中，越往外保存得越早。每种颜色是一个顶层文件夹。`node_modules` 这类由工具生成的文件夹会收成一个名字，后面写着数量。点一个名字就能读到文件。

下面的时间条上是日志记下的时刻，拖动它就能往回走。保存时，文件一写进归档，它的名字就变黑。

第一屏请你盯着一个点看 12 秒。字是琥珀色，底是紫色，所以字变成灰色后，你的眼睛会给它加上一种屏幕上没有的颜色。删掉的文件也这样留在磁盘上。这一段可以跳过。

## 其他工具

如果 Afterimage 没找到你的文件，可以试试下面这些。它们都免费，我在同样的四块 Linux 磁盘上跑过。

- ext4magic 的两个分支，作者是 [nurfed1](https://github.com/nurfed1/ext4magic) 和 [haturatu](https://github.com/haturatu/ext4magic)。在两块较容易的盘上，它们找回的和 Afterimage 一样多。需要自己编译，用 root 运行，打不开 `.vhdx`。
- [R-Linux](https://www.r-studio.com/free-linux-recovery/) 有图形界面，在那两块盘上找回的几乎一样多。
- [PhotoRec](https://www.cgsecurity.org/wiki/PhotoRec) 按内容找文件，没有文件名。日志里什么都没有时可以用它。

## 自己运行

```sh
npm install
npm run dev
```

| 文件夹 | 内容 |
| ------ | ---- |
| `src/core` | 读取 VHDX、ext4、日志和 Git 对象 |
| `src/model` | 某一时刻的文件夹树 |
| `src/save` | 写出 tar 归档 |
| `src/wall` | 在 GPU 上排文件名 |
| `src/ui` | 页面 |
| `cli` | Linux 上的本地读取程序 |

如果 Afterimage 说一个文件是完整的，实际却不是，请[提一个 issue](https://github.com/Galaxy-ghost/afterimage/issues/new)，写明磁盘来自哪个系统、页面上显示了什么。请不要附上你的磁盘。

提交 pull request 之前，请运行 `npm run lint` 和 `npm run build`。

## 许可

代码使用 [AGPL 3.0](LICENSE)。字体是 [Roboto Flex](https://github.com/googlefonts/roboto-flex)、[Atkinson Hyperlegible Next](https://github.com/googlefonts/atkinson-hyperlegible-next) 和 [Atkinson Hyperlegible Mono](https://github.com/googlefonts/atkinson-hyperlegible-next-mono)，使用 SIL Open Font License。字体许可在 `public/fonts`。
