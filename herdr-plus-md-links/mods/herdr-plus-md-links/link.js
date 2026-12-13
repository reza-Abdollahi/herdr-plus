import { run } from "herdr";
import { createMarkdownHandler } from "./link-core.js";

export const handleLink = createMarkdownHandler(run);
