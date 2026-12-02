/** 操作中心 undo 的 command service。 */
export function createLibraryHistoryActions(repository) {
  return Object.freeze({
    undoLast(expectedRevision) {
      return expectedRevision === undefined
        ? repository.undoLast()
        : repository.undoLast(expectedRevision);
    },
  });
}

