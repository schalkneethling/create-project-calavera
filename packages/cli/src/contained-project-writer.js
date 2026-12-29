// @ts-check
import { dirname, relative, resolve, sep } from "node:path";

import { refuseLinkedArtifactFolders } from "./artifact-lifecycle.js";
import { refuseFileLinksOutsideProject } from "./project-file-links.js";
import { ProjectWriteRefusal, directProjectWriter } from "./utils/project-writer.js";

/**
 * Review of #1432: a writer for one run of the agent bootstrap that checks each target again just
 * before it writes, as `refuseLinkedArtifactFolders` (#1193, #1231) and
 * `refuseFileLinksOutsideProject` (#1239) checked it before the first write. Those checks see the
 * project as it was then, and a run's own writes, such as the skill copy that replaces
 * `.agents/skills/calavera`, can change where a later write lands. Checking again at each write
 * means that no order of writes can lead one out of the project through a link. The checks before
 * the first write still refuse every link that the run's own writes could change, so a dry run
 * reports what the run writes, and this check stops a run only when something else changed the
 * project partway through it. Its refusal says what the run had already written, because those
 * files stay.
 *
 * @param {string} [root] The project folder, which each path is relative to.
 * @returns {import("./utils/project-writer.js").ProjectWriter}
 */
export function containedProjectWriter(root = ".") {
  /** @type {string[]} Project paths, in the order they were written. */
  const written = [];

  /** @param {string} path */
  function record(path) {
    const projectPath = relative(resolve(root), resolve(root, path));
    // A file copied into a replaced folder is named by that folder.
    if (!written.some((each) => projectPath === each || projectPath.startsWith(`${each}${sep}`))) {
      written.push(projectPath);
    }
  }

  /**
   * @param {() => Promise<void>} check
   */
  async function checkAgain(check) {
    try {
      await check();
    } catch (error) {
      const refusal = /** @type {Error & { code?: string }} */ (error);
      const done =
        written.length === 0
          ? "Calavera stopped before it wrote anything."
          : `Calavera stopped after it wrote ${written.join(", ")}.`;
      throw new ProjectWriteRefusal(`${refusal.message} ${done}`, refusal);
    }
  }

  /** @param {string} path */
  const checkFile = (path) =>
    checkAgain(async () => {
      await refuseLinkedArtifactFolders([dirname(path)], root);
      await refuseFileLinksOutsideProject([path], { root });
    });

  return {
    async writeFile(path, data) {
      await checkFile(path);
      await directProjectWriter.writeFile(resolve(root, path), data);
      record(path);
    },
    async replaceFile(path, data) {
      await checkFile(path);
      await directProjectWriter.replaceFile(resolve(root, path), data);
      record(path);
    },
    async copyFile(source, path) {
      await checkFile(path);
      await directProjectWriter.copyFile(source, resolve(root, path));
      record(path);
    },
    async replaceFolder(path) {
      await checkAgain(() => refuseLinkedArtifactFolders([path], root));
      await directProjectWriter.replaceFolder(resolve(root, path));
      record(path);
    },
  };
}
