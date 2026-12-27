import { Backdrop, Box } from "@mui/material";
import i18next from "i18next";
import React, { useCallback, useEffect, useState } from "react";
import FilerobotImageEditor from "react-filerobot-image-editor";
import { useTranslation } from "react-i18next";
import { getFileEntityUrl } from "../../../api/api.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import { saveImage, switchToImageViewer } from "../../../redux/thunks/viewer.ts";
import { fileExtension, getFileLinkedUri } from "../../../util";
import "./editor.css";

export const editorSupportedExt = ["jpg", "jpeg", "png", "webp"];

const ImageEditor = () => {
  const { i18n } = useTranslation();
  const [nsLoaded, setNsLoaded] = useState(false);
  const [retry, setRetry] = useState(false);

  useEffect(() => {
    i18next.loadNamespaces(["image_editor"]).then(() => {
      setNsLoaded(true);
    });
  }, []);

  const editorState = useAppSelector((state) => state.globalState.imageEditor);
  const dispatch = useAppDispatch();
  const [imageSrc, setImageSrc] = React.useState<string | undefined>(undefined);
  useEffect(() => {
    let active = true;
    setImageSrc(undefined);
    setRetry(false);
    if (editorState?.open) {
      dispatch(
        getFileEntityUrl({
          no_cache: true,
          uris: [getFileLinkedUri(editorState.file)],
          entity: editorState.version,
        }),
      )
        .then((res) => {
          if (active) setImageSrc(res.urls[0].url);
        })
        .catch(() => {
          if (active) dispatch(switchToImageViewer());
        });
    }
    return () => {
      active = false;
    };
  }, [dispatch, editorState]);

  const save = useCallback(
    async (name: string, data?: string) => {
      if (!data || !editorState?.file) {
        return;
      }

      // Filerobot marks the edit as saved before the server answers.
      if (!(await dispatch(saveImage(name, data, editorState.file, editorState.version)))) setRetry(true);
    },
    [dispatch, editorState],
  );

  return (
    <>
      <Backdrop
        sx={{
          zIndex: (theme) => theme.zIndex.drawer + 1,
        }}
        open={true}
      >
        <Box sx={{ width: "100%", height: "100%" }}>
          {editorState && imageSrc && nsLoaded && (
            <FilerobotImageEditor
              translations={i18n.getResourceBundle(i18n.language, "image_editor")}
              useBackendTranslations={false}
              source={imageSrc}
              onSave={async (editedImageObject, _designState) => {
                const { name, extension, fullName, imageBase64 } = editedImageObject;
                await save(fullName ?? name + "." + extension, imageBase64);
              }}
              defaultSavedImageName={editorState.file.name}
              // @ts-ignore
              defaultSavedImageType={fileExtension(editorState.file.name) ?? "png"}
              onClose={() => dispatch(switchToImageViewer())}
              disableSaveIfNoChanges={!retry}
              previewPixelRatio={window.devicePixelRatio}
              savingPixelRatio={4}
            />
          )}
        </Box>
      </Backdrop>
    </>
  );
};

export default ImageEditor;
