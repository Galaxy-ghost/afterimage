import "./ui/style.css";
import { openSession } from "./session/index.ts";
import { App } from "./ui/app.ts";

const app = new App(openSession);
app.start();

// The command line reader serves the disk itself and opens the page at #disk=<address>.
const served = new URLSearchParams(location.hash.slice(1)).get("disk");
if (served) app.openDisk({ kind: "url", url: served }, "your disk", null);
