import WalletCreditCard from "../../../Icons/WalletCreditCard";
import {
  Autocomplete,
  Box,
  Checkbox,
  Collapse,
  createFilterOptions,
  FormControl,
  FormControlLabel,
  InputAdornment,
  List,
  ListItemButton,
  ListItemSecondaryAction,
  ListItemText,
  Stack,
  styled,
  TextField,
  Theme,
  Typography,
} from "@mui/material";
import MuiAccordion from "@mui/material/Accordion";
import MuiAccordionDetails from "@mui/material/AccordionDetails";
import MuiAccordionSummary from "@mui/material/AccordionSummary";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileResponse, FileType } from "../../../../api/explorer.ts";
import { useAppSelector } from "../../../../redux/hooks";
import { FilledTextField, SmallFormControlLabel } from "../../../Common/StyledComponents.tsx";
import BookInformation from "../../../Icons/BookInformation.tsx";
import ClockArrowDownload from "../../../Icons/ClockArrowDownload.tsx";
import Eye from "../../../Icons/Eye.tsx";
import TableSettingsOutlined from "../../../Icons/TableSettings.tsx";
import Tag from "../../../Icons/Tag.tsx";
import Timer from "../../../Icons/Timer.tsx";

const Accordion = styled(MuiAccordion)(() => ({
  border: "0px solid rgba(0, 0, 0, .125)",
  boxShadow: "none",
  "&:not(:last-child)": {
    borderBottom: 0,
  },
  "&:before": {
    display: "none",
  },
  ".Mui-expanded": {
    margin: "0 0",
    minHeight: 0,
  },
  "&.Mui-expanded": {
    margin: "0 0",
    minHeight: 0,
  },
}));

const AccordionSummary = styled(MuiAccordionSummary)(({ theme }) => ({
  padding: 0,
  "& .MuiAccordionSummary-content": {
    margin: 0,
    display: "initial",
    "&.Mui-expanded": {
      margin: "0 0",
    },
  },
  "&.Mui-expanded": {
    borderRadius: "12px 12px 0 0",
    backgroundColor: theme.palette.mode == "light" ? "rgba(0, 0, 0, 0.06)" : "rgba(255, 255, 255, 0.09)",
    minHeight: "0px!important",
  },
}));

const AccordionDetails = styled(MuiAccordionDetails)(({ theme }) => ({
  padding: theme.spacing(1.5, 3, 2.5),
  [theme.breakpoints.down("sm")]: { padding: theme.spacing(1, 1.5, 2) },
  backgroundColor: theme.palette.mode == "light" ? "rgba(0, 0, 0, 0.06)" : "rgba(255, 255, 255, 0.09)",
  borderRadius: "0 0 12px 12px",
  fontSize: theme.typography.body2.fontSize,
  lineHeight: 1.6,
  color: theme.palette.text.secondary,
}));

const shareOptionRow = (theme: Theme) => ({
  minHeight: 48,
  padding: theme.spacing(0.5, 2),
  gap: theme.spacing(1),
  borderRadius: theme.shape.borderRadius,
  "& .MuiCheckbox-root": { padding: theme.spacing(1), flexShrink: 0 },
  [theme.breakpoints.down("sm")]: { paddingInline: theme.spacing(1) },
});

const ShareOptionIcon = styled("span")(({ theme }) => ({
  display: "flex",
  flex: `0 0 ${theme.spacing(7)}`,
  color: theme.palette.action.active,
  "& .MuiSvgIcon-root": { fontSize: theme.typography.pxToRem(20) },
  [theme.breakpoints.down("sm")]: { flexBasis: theme.spacing(4) },
}));

const StyledListItemButton = styled(ListItemButton)(({ theme }) => ({
  ...shareOptionRow(theme),
  columnGap: 0,
  "& .MuiListItemSecondaryAction-root": {
    position: "static",
    transform: "none",
    marginLeft: theme.spacing(1),
    flexShrink: 0,
  },
  "& .MuiListItemText-root": { margin: 0 },
  "& .MuiListItemText-primary": { lineHeight: 1.5, overflowWrap: "anywhere" },
}));

const ShareToggle = styled(FormControlLabel)(({ theme }) => ({
  ...shareOptionRow(theme),
  display: "flex",
  justifyContent: "space-between",
  margin: 0,
  "&:is(:hover, :focus-within)": { backgroundColor: theme.palette.action.hover },
  transition: theme.transitions.create("background-color"),
  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
}));

export interface ShareSetting {
  access?: Record<string, number>;
  price_enabled?: boolean;
  price?: number;
  is_private?: boolean;
  use_custom_password?: boolean;
  password?: string;
  share_view?: boolean;
  show_readme?: boolean;
  downloads?: boolean;
  expires?: boolean;
  keep_downloads?: boolean;
  keep_expire?: boolean;
  note_enabled?: boolean;
  note?: string;

  downloads_val: valueOption;
  expires_val: valueOption;
}

const maxSharePrice = 1_000_000_000;

export function validSharePrice({ price_enabled, price }: ShareSetting) {
  return !price_enabled || (price !== undefined && Number.isInteger(price) && price >= 1 && price <= maxSharePrice);
}

export function validShareSettings(setting: ShareSetting) {
  const custom = setting.is_private && setting.use_custom_password;
  return validSharePrice(setting) && (!custom || /^[a-zA-Z0-9]{1,32}$/.test(setting.password ?? ""));
}

export interface ShareSettingProps {
  setting: ShareSetting;
  file?: FileResponse;
  onSettingChange: (value: ShareSetting) => void;
  editing?: boolean;
}

interface valueOption {
  value: number;
  label: string;
  inputValue?: string;
}

export const expireOptions: valueOption[] = [
  { value: 300, label: "modals.5minutes" },
  { value: 3600, label: "modals.1hour" },
  { value: 24 * 3600, label: "modals.1day" },
  { value: 7 * 24 * 3600, label: "modals.7days" },
  { value: 30 * 24 * 3600, label: "modals.30days" },
];

export const downloadOptions: valueOption[] = [
  { value: 1, label: "1" },
  { value: 2, label: "2" },
  { value: 3, label: "3" },
  { value: 4, label: "4" },
  { value: 5, label: "5" },
  { value: 20, label: "20" },
  { value: 50, label: "50" },
  { value: 100, label: "100" },
];

const isNumeric = (num: any) =>
  (typeof num === "number" || (typeof num === "string" && num.trim() !== "")) && !isNaN(num as number);

const filter = createFilterOptions<valueOption>();

const ShareSettingContent = ({ setting, file, editing, onSettingChange }: ShareSettingProps) => {
  const { t } = useTranslation();
  const sellerPercent = useAppSelector((state) => state.siteConfig.basic.config.share_seller_percent ?? 100);
  const revenue = Math.floor(((setting.price || 0) * sellerPercent) / 100);
  const validPrice = validSharePrice(setting);
  const viewDescriptionId = useId();

  const [expanded, setExpanded] = useState<string | undefined>(undefined);

  const handleExpand = (panel: string) => (_event: any, isExpanded: boolean) => {
    setExpanded(isExpanded ? panel : undefined);
  };

  const handleCheck = (prop: "is_private" | "expires" | "downloads" | "note_enabled") => () => {
    if (!setting[prop]) {
      handleExpand(prop === "note_enabled" ? "note" : prop)(null, true);
    }

    const next = { ...setting, [prop]: !setting[prop] };
    if (prop === "downloads") next.keep_downloads = false;
    if (prop === "expires") next.keep_expire = false;
    onSettingChange(next);
  };

  return (
    <List
      sx={{
        padding: 0,
      }}
    >
      <Accordion
        disabled={editing}
        expanded={expanded === "is_private" && !!setting.is_private && !editing}
        onChange={(_, open) => {
          if (!setting.is_private) handleCheck("is_private")();
          else setExpanded(open ? "is_private" : undefined);
        }}
      >
        <AccordionSummary aria-controls="panel1a-content" id="panel1a-header">
          <StyledListItemButton>
            <ShareOptionIcon>
              <Eye />
            </ShareOptionIcon>
            <ListItemText primary={t("application:modals.privateShare")} />
            <ListItemSecondaryAction>
              <Checkbox
                slotProps={{ input: { "aria-label": t("application:modals.privateShare") } }}
                disabled={editing}
                checked={!!setting.is_private}
                onClick={(event) => event.stopPropagation()}
                onChange={handleCheck("is_private")}
              />
            </ListItemSecondaryAction>
          </StyledListItemButton>
        </AccordionSummary>
        <AccordionDetails sx={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          {setting.is_private && !editing && (
            <Stack sx={{ width: "100%" }}>
              <SmallFormControlLabel
                control={
                  <Checkbox
                    size="small"
                    checked={!!setting.use_custom_password}
                    onChange={() => {
                      onSettingChange({ ...setting, use_custom_password: !setting.use_custom_password });
                    }}
                  />
                }
                label={t("application:modals.useCustomPassword")}
              />
              <Collapse in={setting.use_custom_password}>
                <FormControl variant="standard" fullWidth sx={{ mt: 1 }}>
                  <FilledTextField
                    label={t("application:modals.sharePassword")}
                    slotProps={{
                      htmlInput: {
                        maxLength: 32,
                        pattern: "[A-Za-z0-9]{1,32}",
                      },
                    }}
                    value={setting.password ?? ""}
                    onChange={(e) => {
                      const value = e.target.value.trim();
                      if (!/^[a-zA-Z0-9]*$/.test(value) || value.length > 32) return;
                      onSettingChange({ ...setting, password: value });
                    }}
                    required
                  />
                </FormControl>
              </Collapse>
            </Stack>
          )}
        </AccordionDetails>
      </Accordion>
      {file?.type == FileType.folder && (
        <>
          {(
            [
              ["share_view", "modals.shareView", TableSettingsOutlined],
              ["show_readme", "modals.showReadme", BookInformation],
            ] as const
          ).map(([field, label, Icon]) => {
            const showDescription = field === "share_view";
            return (
              <Box key={field} sx={showDescription ? { borderRadius: 1, bgcolor: "action.hover" } : undefined}>
                <ShareToggle
                  labelPlacement="start"
                  disableTypography
                  label={
                    <Stack component="span" direction="row" alignItems="center" sx={{ minWidth: 0 }}>
                      <ShareOptionIcon>
                        <Icon />
                      </ShareOptionIcon>
                      <Typography component="span" sx={{ lineHeight: 1.5, overflowWrap: "anywhere" }}>
                        {t(label)}
                      </Typography>
                    </Stack>
                  }
                  control={
                    <Checkbox
                      checked={!!setting[field]}
                      slotProps={{ input: { "aria-describedby": showDescription ? viewDescriptionId : undefined } }}
                      onChange={(_, checked) => onSettingChange({ ...setting, [field]: checked })}
                    />
                  }
                />
                {showDescription && (
                  <Typography
                    id={viewDescriptionId}
                    variant="body2"
                    color="text.secondary"
                    sx={{ px: { xs: 1.5, sm: 3 }, pt: 1, pb: { xs: 1.5, sm: 2.5 }, lineHeight: 1.6 }}
                  >
                    {t("modals.shareViewDes")}
                  </Typography>
                )}
              </Box>
            );
          })}
        </>
      )}
      <Accordion expanded={expanded === "expires"} onChange={handleExpand("expires")}>
        <AccordionSummary aria-controls="panel1a-content" id="panel1a-header">
          <StyledListItemButton>
            <ShareOptionIcon>
              <Timer />
            </ShareOptionIcon>
            <ListItemText primary={t("modals.expireAutomatically")} />
            <ListItemSecondaryAction>
              <Checkbox
                checked={!!setting.expires}
                slotProps={{ input: { "aria-label": t("modals.expireAutomatically") } }}
                onChange={handleCheck("expires")}
              />
            </ListItemSecondaryAction>
          </StyledListItemButton>
        </AccordionSummary>
        <AccordionDetails sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
          <Typography>{t("application:modals.expirePrefix")}</Typography>
          <FormControl variant="standard" sx={{ width: 150, maxWidth: "100%" }}>
            <Autocomplete
              value={setting.expires_val}
              filterOptions={(options, params) => {
                const filtered = filter(options, params);

                const { inputValue } = params;
                const value = parseInt(inputValue) * 60;
                if (inputValue !== "" && isNumeric(inputValue) && parseInt(inputValue) > 0 && value != 300) {
                  filtered.push({
                    inputValue,
                    value,
                    label: inputValue + " " + t("application:modals.minutes"),
                  });
                }

                return filtered;
              }}
              onChange={(_event, newValue) => {
                let expiry = 0;
                let label = "";
                if (typeof newValue === "string") {
                  expiry = parseInt(newValue);
                  label = newValue + " " + t("application:modals.minutes");
                } else {
                  expiry = newValue?.value ?? 0;
                  label = newValue?.label ?? "";
                }

                onSettingChange({
                  ...setting,
                  keep_expire: false,
                  expires_val: { value: expiry, label },
                });
              }}
              freeSolo
              getOptionLabel={(option: string | valueOption) => (typeof option === "string" ? option : t(option.label))}
              disableClearable
              options={expireOptions}
              renderInput={(params) => <TextField {...params} variant="standard" />}
            />
          </FormControl>
          <Typography>{t("application:modals.expireSuffix")}</Typography>
        </AccordionDetails>
      </Accordion>
      {file?.type == FileType.file && (
        <Accordion expanded={expanded === "downloads"} onChange={handleExpand("downloads")}>
          <AccordionSummary aria-controls="panel1a-content" id="panel1a-header">
            <StyledListItemButton>
              <ShareOptionIcon>
                <ClockArrowDownload />
              </ShareOptionIcon>
              <ListItemText primary={t("application:modals.expireAfterDownload")} />
              <ListItemSecondaryAction>
                <Checkbox
                  checked={!!setting.downloads}
                  slotProps={{ input: { "aria-label": t("modals.expireAfterDownload") } }}
                  onChange={handleCheck("downloads")}
                />
              </ListItemSecondaryAction>
            </StyledListItemButton>
          </AccordionSummary>
          <AccordionDetails sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
            <Typography>{t("application:modals.expirePrefix")}</Typography>
            <FormControl variant="standard" sx={{ width: 168, maxWidth: "100%" }}>
              <Autocomplete
                value={setting.downloads_val}
                filterOptions={(options, params) => {
                  const filtered = filter(options, params);

                  const { inputValue } = params;
                  const value = parseInt(inputValue);
                  if (
                    inputValue !== "" &&
                    isNumeric(inputValue) &&
                    parseInt(inputValue) > 0 &&
                    !filtered.find((v) => v.value == value)
                  ) {
                    filtered.push({
                      inputValue,
                      value,
                      label: inputValue,
                    });
                  }

                  return filtered;
                }}
                onChange={(_event, newValue) => {
                  let downloads = 0;
                  let label = "";
                  if (typeof newValue === "string") {
                    downloads = parseInt(newValue);
                    label = newValue;
                  } else {
                    downloads = newValue?.value ?? 0;
                    label = newValue?.label ?? "";
                  }

                  onSettingChange({
                    ...setting,
                    keep_downloads: false,
                    downloads_val: { value: downloads, label },
                  });
                }}
                freeSolo
                getOptionLabel={(option: string | valueOption) =>
                  typeof option === "string"
                    ? option
                    : t("application:modals.downloadLimitOptions", {
                        num: option.label,
                      })
                }
                disableClearable
                options={downloadOptions}
                renderInput={(params) => <TextField {...params} variant="standard" />}
              />
            </FormControl>
            <Typography>{t("application:modals.expireSuffix")}</Typography>
          </AccordionDetails>
        </Accordion>
      )}
      <Accordion expanded={expanded === "price"} onChange={handleExpand("price")}>
        <AccordionSummary>
          <StyledListItemButton>
            <ShareOptionIcon>
              <WalletCreditCard />
            </ShareOptionIcon>
            <ListItemText primary={t("delighted.paidShare")} />
            <ListItemSecondaryAction>
              <Checkbox
                slotProps={{ input: { "aria-label": t("delighted.paidShare") } }}
                checked={!!setting.price_enabled}
                onChange={(_, checked) => {
                  onSettingChange({ ...setting, price_enabled: checked, price: checked ? 1 : 0 });
                  setExpanded(checked ? "price" : undefined);
                }}
              />
            </ListItemSecondaryAction>
          </StyledListItemButton>
        </AccordionSummary>
        <AccordionDetails>
          <FilledTextField
            fullWidth
            variant="filled"
            type="number"
            label={t("delighted.sharePrice")}
            slotProps={{ htmlInput: { min: 1, max: maxSharePrice, step: 1, inputMode: "numeric" } }}
            value={setting.price_enabled ? setting.price ?? "" : ""}
            disabled={!setting.price_enabled}
            error={!validPrice}
            helperText={validPrice ? t("delighted.ownerRevenue", { count: revenue }) : t("delighted.invalidSharePrice")}
            onChange={(e) =>
              onSettingChange({
                ...setting,
                price: e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
          />
        </AccordionDetails>
      </Accordion>
      <Accordion expanded={expanded === "note"} onChange={handleExpand("note")}>
        <AccordionSummary aria-controls="panel-note-content" id="panel-note-header">
          <StyledListItemButton>
            <ShareOptionIcon>
              <Tag />
            </ShareOptionIcon>
            <ListItemText primary={t("application:modals.shareNote")} />
            <ListItemSecondaryAction>
              <Checkbox
                checked={!!setting.note_enabled}
                slotProps={{ input: { "aria-label": t("modals.shareNote") } }}
                onChange={handleCheck("note_enabled")}
              />
            </ListItemSecondaryAction>
          </StyledListItemButton>
        </AccordionSummary>
        <AccordionDetails>
          <FilledTextField
            variant="filled"
            fullWidth
            label={t("application:modals.shareNote")}
            placeholder={t("application:modals.shareNotePlaceholder")}
            value={setting.note ?? ""}
            onChange={(e) => {
              const val = e.target.value.replace(/[\r\n]+/g, " ");
              if (val.length <= 100) {
                onSettingChange({
                  ...setting,
                  note_enabled: val.length > 0 ? true : setting.note_enabled,
                  note: val,
                });
              }
            }}
            slotProps={{
              htmlInput: { maxLength: 100 },
              input: {
                endAdornment:
                  (setting.note?.length ?? 0) >= 80 ? (
                    <InputAdornment position="end">
                      <Typography
                        variant="caption"
                        color={(setting.note?.length ?? 0) >= 100 ? "warning.main" : "text.secondary"}
                        sx={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {setting.note?.length}/100
                      </Typography>
                    </InputAdornment>
                  ) : undefined,
              },
            }}
          />
        </AccordionDetails>
      </Accordion>
    </List>
  );
};

export default ShareSettingContent;
