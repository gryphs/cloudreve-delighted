import { FileResponse, NavigatorCapability } from "../api/explorer.ts";
import SessionManager from "../session";
import Boolset from "./boolset";
import CrUri, { Filesystem } from "./uri.ts";

export function validShareDestination(src: CrUri, dst: CrUri, isCopy: boolean) {
  if (isCopy && (src.fs() === Filesystem.my || dst.fs() === Filesystem.my)) {
    return [Filesystem.my, Filesystem.share].includes(src.fs()) && [Filesystem.my, Filesystem.share].includes(dst.fs());
  }
  return src.fs() === Filesystem.share && dst.fs() === Filesystem.share && src.id() === dst.id();
}

// canCopyMoveTo checks if the files can be copied or moved to the destination.
export function canCopyMoveTo(files: FileResponse[], dst: string, isCopy: boolean): boolean {
  if (!files.length) return false;
  const dstUri = new CrUri(dst);
  const srcUri = new CrUri(files[0].path);
  if (srcUri.fs() === Filesystem.share || dstUri.fs() === Filesystem.share) {
    return (
      !!SessionManager.currentLoginOrNull() &&
      validShareDestination(srcUri, dstUri, isCopy) &&
      files.every((file) => {
        const path = new CrUri(file.path);
        return (
          path.fs() === srcUri.fs() &&
          path.id() === srcUri.id() &&
          (isCopy || new Boolset(file.capability).enabled(NavigatorCapability.soft_delete))
        );
      })
    );
  }
  if (isCopy) {
    return srcUri.fs() == dstUri.fs() && srcUri.fs() == Filesystem.my;
  } else {
    switch (srcUri.fs()) {
      case Filesystem.my:
        return dstUri.fs() == Filesystem.my || dstUri.fs() == Filesystem.trash;
      case Filesystem.trash:
        return dstUri.fs() == Filesystem.my;
    }
  }

  return false;
}
