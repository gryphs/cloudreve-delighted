import CancelRounded from "@mui/icons-material/CancelRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import SearchOutlined from "@mui/icons-material/SearchOutlined";
import TuneRounded from "@mui/icons-material/TuneRounded";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogContent,
  Divider,
  Grow,
  IconButton,
  InputAdornment,
  LinearProgress,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { TransitionProps } from "@mui/material/transitions";
import { forwardRef, lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { defaultPath } from "../../../hooks/useNavigation";
import { setSearchPopup } from "../../../redux/globalStateSlice";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { navigateToPath } from "../../../redux/thunks/filemanager";
import SessionManager from "../../../session";
import {
  allowedSearchBase,
  editKeywords,
  readSearch,
  searchConditions,
  SearchDraft,
  searchPath,
  searchScopes,
  validRanges,
} from "../../../util/search";
import { FileManagerIndex } from "../FileManager";
import SearchFilters from "./SearchFilters";
import { AppliedFilters } from "./SearchIndicator";
import SearchSuggestions from "./SearchSuggestions";

const AdvanceSearch = lazy(() => import("./AdvanceSearch/AdvanceSearch"));

export const GrowDialogTransition = forwardRef(function Transition(
  props: TransitionProps & { children: React.ReactElement<any, any> },
  ref: React.Ref<unknown>,
) {
  return <Grow ref={ref} {...props} />;
});

interface SearchContext {
  path: string;
  accountId?: string;
  singleFile: boolean;
}

function SearchForm({ path, accountId, singleFile }: SearchContext) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [origin] = useState({ path, accountId });
  const scopes = searchScopes(path, accountId, singleFile);
  const initialBase = scopes[0]?.base ?? "";
  const [draft, setDraft] = useState<SearchDraft>(() => ({ base: initialBase, params: readSearch(path).params }));
  const [text, setText] = useState(() => draft.params.name?.join(" ") ?? "");
  const [advanced, setAdvanced] = useState(false);
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLInputElement>();
  const stale = origin.accountId !== accountId || origin.path !== path;
  useEffect(() => {
    if (stale) dispatch(setSearchPopup(false));
  }, [stale, dispatch]);
  if (stale) return null;

  // The folder picker in advanced search may have chosen a different subfolder.
  if (draft.base && !scopes.some((scope) => scope.base === draft.base)) {
    const picked = searchScopes(draft.base, accountId)[0];
    if (picked) scopes.unshift(picked);
  }
  const close = () => dispatch(setSearchPopup(false));
  const hasFilters = searchConditions(draft.params).length > 0;
  const valid = validRanges(draft.params);
  const allowed = allowedSearchBase(path, draft.base, accountId);
  const submit = (next: SearchDraft) => {
    if (composing || !searchConditions(next.params).length || !validRanges(next.params)) return;
    if (!allowedSearchBase(path, next.base, accountId)) return;
    if (SessionManager.currentLoginOrNull()?.user.id !== accountId) return close();
    dispatch(navigateToPath(FileManagerIndex.main, searchPath(next)));
    close();
  };
  const reset = () => {
    setText("");
    setDraft({ base: initialBase, params: {} });
    inputRef.current?.focus();
  };
  const updateText = (value: string) => {
    setText(value);
    setDraft((current) => ({ ...current, params: editKeywords(current.params, value) }));
  };

  if (advanced) {
    return (
      <Suspense fallback={<LinearProgress />}>
        <AdvanceSearch
          initial={draft}
          allowedBase={(base) => allowedSearchBase(path, base, accountId)}
          onBack={(next) => {
            setDraft(next);
            setText(next.params.name?.join(" ") ?? "");
            setAdvanced(false);
          }}
          onSearch={submit}
        />
      </Suspense>
    );
  }

  return (
    <Dialog
      open
      fullWidth
      maxWidth="md"
      aria-label={t("navbar.searchFilesTitle")}
      onClose={(_, reason) => {
        if (!composing || reason !== "escapeKeyDown") close();
      }}
      sx={{
        zIndex: (theme) => theme.zIndex.modal - 1,
        "& .MuiDialog-container": { alignItems: "flex-start" },
        "& .MuiDialog-paper": { m: { xs: 1, sm: 4 }, width: { xs: "calc(100% - 16px)", sm: "calc(100% - 64px)" } },
      }}
    >
      <DialogContent sx={{ p: 0 }}>
        <Stack sx={{ px: { xs: 1.5, sm: 2.5 }, pt: 1, pb: 1.5 }} gap={1.5}>
          <Stack direction="row" alignItems="center">
            <TextField
              autoFocus
              fullWidth
              inputRef={inputRef}
              placeholder={t("navbar.searchFiles")}
              value={text}
              onChange={(event) => updateText(event.target.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.stopPropagation();
                if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                submit(draft);
              }}
              sx={{ "& fieldset": { border: "none" }, "& .MuiInputBase-root": { pl: 0, pr: 0 } }}
              slotProps={{
                htmlInput: { "aria-label": t("navbar.searchFilesTitle"), autoComplete: "off", enterKeyHint: "search" },
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchOutlined />
                    </InputAdornment>
                  ),
                  endAdornment: text && (
                    <Tooltip title={t("searchFilters.clearText")}>
                      <IconButton
                        aria-label={t("searchFilters.clearText")}
                        onClick={() => {
                          updateText("");
                          inputRef.current?.focus();
                        }}
                      >
                        <CancelRounded fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  ),
                },
              }}
            />
            {text && <Divider orientation="vertical" sx={{ mx: 0.75, height: 24 }} />}
            <Tooltip title={t("common:close")}>
              <IconButton aria-label={t("common:close")} onClick={close}>
                <CloseRounded />
              </IconButton>
            </Tooltip>
          </Stack>
          {scopes.length > 0 && <SearchFilters scopes={scopes} draft={draft} onChange={setDraft} />}
          <AppliedFilters advancedOnly params={draft.params} onChange={(params) => setDraft({ ...draft, params })} />
          {draft.params.name?.length && (draft.params.name_op_or || !draft.params.case_folding) ? (
            <Typography variant="caption" color="text.secondary">
              {[
                draft.params.name_op_or && t("searchFilters.matchAny"),
                !draft.params.case_folding && t("searchFilters.matchCase"),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Typography>
          ) : null}
          {!valid && <Alert severity="warning">{t("searchFilters.invalidRange")}</Alert>}
          {!allowed && <Alert severity="warning">{t("searchFilters.invalidScope")}</Alert>}
          <Stack
            direction="row"
            columnGap={1}
            alignItems="center"
            flexWrap="wrap"
            rowGap={0.75}
            sx={{ "& button": { textTransform: "none" } }}
          >
            <Button startIcon={<TuneRounded />} disabled={!draft.base || composing} onClick={() => setAdvanced(true)}>
              {t("navbar.advancedSearch")}
            </Button>
            <Box flexGrow={1} />
            <Button color="inherit" disabled={!hasFilters && !text && draft.base === initialBase} onClick={reset}>
              {t("searchFilters.reset")}
            </Button>
            <Button
              variant="contained"
              disabled={composing || !hasFilters || !allowed || !valid}
              onClick={() => submit(draft)}
            >
              {t("searchFilters.search")}
            </Button>
          </Stack>
        </Stack>
        {!composing && allowed && <SearchSuggestions draft={draft} accountId={accountId} />}
      </DialogContent>
    </Dialog>
  );
}

export default function SearchPopup() {
  const open = useAppSelector((state) => state.globalState.searchPopupOpen);
  const path = useAppSelector((state) => state.fileManager[FileManagerIndex.main].path);
  const singleFile = useAppSelector((state) => state.fileManager[FileManagerIndex.main].list?.single_file_view);
  if (!open) return null;
  return (
    <SearchForm
      path={path ?? defaultPath}
      accountId={SessionManager.currentLoginOrNull()?.user.id}
      singleFile={!!singleFile}
    />
  );
}
