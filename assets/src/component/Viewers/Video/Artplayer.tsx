import { Box, BoxProps } from "@mui/material";
import { fileExtension } from "../../../util";
import Artplayer from "artplayer";
import artplayerPluginChapter from "artplayer-plugin-chapter";
import artplayerPluginHlsControl from "artplayer-plugin-hls-control";
import { CrMaskedPrefix } from "./VideoViewer";
import Hls, { FragmentLoaderContext, HlsConfig, Loader, LoaderContext, PlaylistLoaderContext } from "hls.js";
import mpegts from "mpegts.js";
import i18next from "i18next";
import { useEffect, useRef } from "react";
import "./artplayer.css";

export interface PlayerProps extends BoxProps {
  option: any;
  getInstance?: (instance: Artplayer) => void;
  chapters?: any;
  m3u8UrlTransform?: (url: string, isPlaylist?: boolean) => Promise<string>;
  getEntityUrl?: (url: string) => Promise<string>;
}

// HLS supplies either a playlist or fragment context to the same loader.
// Retain the original context (including the Fragment prototype) when
// rewriting relative URLs and do not resume a request after cancellation.
function mediaLoader<T extends LoaderContext>(transform: PlayerProps["m3u8UrlTransform"], playlist: boolean) {
  const Base = Hls.DefaultConfig.loader as new (config: HlsConfig) => Loader<T>;
  return class extends Base {
    private cancelled = false;

    constructor(config: HlsConfig) {
      super(config);
      if (!transform) return;
      const load = this.load.bind(this);
      this.load = (context, config, callbacks) => {
        transform(context.url, playlist).then(
          (url) => {
            if (this.cancelled) return;
            load({ ...context, url }, config, {
              ...callbacks,
              onSuccess: (response, stats, context, details) => {
                callbacks.onSuccess({ ...response, url }, stats, context, details);
              },
            });
          },
          (error: unknown) => {
            if (!this.cancelled) callbacks.onError({ code: 0, text: String(error) }, context, null, this.stats);
          },
        );
      };
    }

    abort() {
      this.cancelled = true;
      super.abort();
    }

    destroy() {
      this.cancelled = true;
      super.destroy();
    }
  };
}

const playM3u8 =
  (
    urlTransform?: (url: string, isPlaylist?: boolean) => Promise<string>,
    getEntityUrl?: (url: string) => Promise<string>,
  ) =>
  (video: HTMLVideoElement, url: string, art: Artplayer) => {
    if (Hls.isSupported()) {
      if (art.hls) art.hls.destroy();
      const hls = new Hls({
        fLoader: mediaLoader<FragmentLoaderContext>(urlTransform, false),
        pLoader: mediaLoader<PlaylistLoaderContext>(urlTransform, true),
        xhrSetup: async (xhr, url) => {
          // Always send cookies, even for cross-origin calls.
          if (url.startsWith(CrMaskedPrefix)) {
            if (getEntityUrl) {
              xhr.open("GET", await getEntityUrl(url), true);
              return;
            }
          }
        },
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      art.hls = hls;
      art.on("destroy", () => hls.destroy());
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;
    } else {
      art.notice.show = "Unsupported playback format: m3u8";
    }
  };

const playFlv = (video: HTMLVideoElement, url: string, art: Artplayer) => {
  if (mpegts.isSupported()) {
    if (art.flv) art.flv.destroy();
    const flv = mpegts.createPlayer(
      {
        type: "flv",
        url: url,
      },
      {
        lazyLoadMaxDuration: 5 * 60,
        accurateSeek: true,
      },
    );
    flv.attachMediaElement(video);
    flv.load();
    art.flv = flv;
    art.on("destroy", () => flv.destroy());
  } else {
    art.notice.show = "Unsupported playback format: flv";
  }
};

export default function Player({
  option,
  chapters,
  getInstance,
  m3u8UrlTransform,
  getEntityUrl,
  ...rest
}: PlayerProps) {
  const artRef = useRef<Artplayer>();
  const ext = fileExtension(option.title);

  useEffect(() => {
    const opts = {
      ...option,
      plugins: [...option.plugins],
      container: artRef.current,
      customType: {
        ...option.customType,
        m3u8: playM3u8(m3u8UrlTransform, getEntityUrl),
        flv: playFlv,
      },
      type: ext,
    };

    if (chapters) {
      opts.plugins.push(artplayerPluginChapter({ chapters }));
    }

    if (ext === "m3u8") {
      opts.plugins.push(
        artplayerPluginHlsControl({
          quality: {
            // Show qualitys in control
            control: true,
            // Show qualitys in setting
            setting: true,
            // Get the quality name from level
            getName: (level) => ("height" in level && level.height ? String(level.height) + "P" : i18next.t("application:fileManager.default")),
            // I18n
            title: i18next.t("application:fileManager.quality"),
            auto: i18next.t("application:fileManager.auto"),
          },
          audio: {
            // Show audios in control
            control: true,
            // Show audios in setting
            setting: true,
            // Get the audio name from track
            getName: (track) => "name" in track && typeof track.name === "string" ? track.name : i18next.t("application:fileManager.default"),
            // I18n
            title: i18next.t("application:fileManager.audioTrack"),
            auto: i18next.t("application:fileManager.auto"),
          },
        }),
      );
    }

    const art = new Artplayer(opts);

    if (getInstance && typeof getInstance === "function") {
      getInstance(art);
    }

    return () => {
      if (art && art.destroy) {
        art.destroy(false);
      }
    };
  }, []);

  return <Box ref={artRef} {...rest}></Box>;
}
