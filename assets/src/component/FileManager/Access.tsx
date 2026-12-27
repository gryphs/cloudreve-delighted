import { useTranslation } from "react-i18next";
import UserAvatar from "../Common/User/UserAvatar";
import Globe from "../Icons/Globe";
import SessionManager from "../../session";
import { useState, useEffect, useMemo } from "react";
import {
  Autocomplete,
  Avatar,
  Box,
  Checkbox,
  Divider,
  IconButton,
  ListItemButton,
  ListItemText,
  ListSubheader,
  Menu,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import ArrowDropDown from "@mui/icons-material/ArrowDropDown";
import CheckRounded from "@mui/icons-material/CheckRounded";
import Close from "@mui/icons-material/Close";
import People from "@mui/icons-material/People";
import PersonOutline from "@mui/icons-material/PersonOutline";
import { useAppDispatch } from "../../redux/hooks";
import { getSearchUser } from "../../api/api";
import { send } from "../../api/request";
import {
  accessRules,
  AccessRules,
  canSetPermission,
  rolePresets,
  sharePermissions,
  togglePermission,
} from "../../util/shareAccess";

export type Rules = AccessRules;
export default function Access({
  value,
  change,
  single,
}: {
  value?: Rules;
  change: (r: Rules) => void;
  single?: boolean;
}) {
  const { t } = useTranslation();
  const common = useMemo<RulesNames>(() => ({ guest: t("delighted.guest"), everyone: t("delighted.everyone") }), [t]);
  const labels = sharePermissions.map((p) => t(p === "comment" ? "discussion.comment" : "delighted." + p));
  const hints = sharePermissions.map((p) => t(p === "comment" ? "discussion.commentHint" : "delighted." + p + "Hint"));
  const rules = accessRules(value);
  const dispatch = useAppDispatch();
  const [key, setKey] = useState("");
  const guest = key === "guest";
  const restrictGuests = !!SessionManager.currentUserGroup()?.restrict_guests;
  const presets = rolePresets(!!single, guest, restrictGuests);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [names, setNames] = useState<RulesNames>({});
  const [options, setOptions] = useState<string[]>([]);
  const [groups, setGroups] = useState<RulesNames>({});
  useEffect(() => {
    dispatch(send<RulesNames>("/file/groups"))
      .then((g) => setGroups(g))
      .catch(() => {});
  }, [dispatch]);
  useEffect(() => {
    let active = true;
    const keyword = query.trim();
    const local = Object.entries({ ...common, ...groups })
      .filter(([, label]) => label.toLocaleLowerCase().includes(keyword.toLocaleLowerCase()))
      .map(([id]) => id);
    setOptions(local);
    if (keyword.length < 2) return;
    const timer = setTimeout(async () => {
      const users = await dispatch(getSearchUser(keyword)).catch(() => []);
      if (!active) return;
      const matches = Object.fromEntries(users.map((u) => [u.id, u.nickname]));
      setNames((n) => ({ ...n, ...matches }));
      setOptions([...local, ...Object.keys(matches)]);
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, groups, common, dispatch]);
  const labelFor = (id: string) => common[id] ?? groups[id] ?? names[id] ?? id;
  return (
    <Box sx={{ pb: 1 }}>
      <Autocomplete
        size="medium"
        value={null}
        options={options.filter((k) => !(k in rules))}
        getOptionLabel={labelFor}
        getOptionKey={(k) => k}
        filterOptions={(matches) => matches}
        onInputChange={(_, v) => setQuery(v)}
        onChange={(_, v) => {
          if (v) change({ ...rules, [v]: 1 });
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            variant="filled"
            hiddenLabel
            inputProps={{ ...params.inputProps, "aria-label": t("delighted.searchPeople") }}
            placeholder={t("delighted.searchPeople")}
          />
        )}
      />
      {[false, true].map((general) => {
        const keys = Object.keys(rules).filter((k) => Object.prototype.hasOwnProperty.call(common, k) === general);
        return keys.length ? (
          <Box key={String(general)}>
            <Typography fontWeight={600} gutterBottom variant="body2" sx={{ mt: 2 }}>
              {general ? t("delighted.general") : t("delighted.precise")}
            </Typography>
            {keys.map((k) => (
              <Box display="flex" key={k} alignItems="center">
                {!general && !k.startsWith("group:") ? (
                  <UserAvatar
                    uid={k}
                    sx={{ width: 36, height: 36 }}
                    onUserLoaded={(u) => setNames((all) => ({ ...all, [k]: u.nickname }))}
                  />
                ) : (
                  <Avatar
                    sx={{
                      width: 36,
                      height: 36,
                      bgcolor: k === "guest" ? "grey.500" : general ? "info.main" : "success.main",
                    }}
                  >
                    {k === "everyone" ? <Globe /> : k.startsWith("group:") ? <People /> : <PersonOutline />}
                  </Avatar>
                )}
                <ListItemButton
                  dense
                  sx={{ minWidth: 0, px: 1.5 }}
                  onClick={(e) => {
                    setKey(k);
                    setAnchor(e.currentTarget);
                  }}
                >
                  <ListItemText
                    primary={labelFor(k)}
                    slotProps={{ primary: { noWrap: true }, secondary: { sx: { overflowWrap: "anywhere" } } }}
                    secondary={
                      <>
                        {labels.filter((_, i) => rules[k] & (1 << i)).join(" · ") || t("delighted.noAccess")}
                        <ArrowDropDown fontSize="small" sx={{ verticalAlign: "middle" }} />
                      </>
                    }
                  />
                </ListItemButton>
                <IconButton
                  aria-label={t("delighted.removeRule")}
                  onClick={() => {
                    const r = { ...rules };
                    delete r[k];
                    change(Object.keys(r).length ? r : { everyone: 0 });
                  }}
                >
                  <Close fontSize="small" />
                </IconButton>
              </Box>
            ))}
          </Box>
        ) : null;
      })}
      <Menu
        open={!!anchor}
        anchorEl={anchor}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        onClose={() => setAnchor(null)}
        MenuListProps={{ "aria-label": t("discussion.accessFor", { name: labelFor(key) }) }}
      >
        {presets.map(({ role, mask }) => (
          <MenuItem
            key={role}
            role="menuitemradio"
            aria-checked={rules[key] === mask}
            selected={rules[key] === mask}
            dense
            onClick={() => change({ ...rules, [key]: mask })}
            sx={{ gap: 1, whiteSpace: "normal" }}
          >
            <CheckRounded sx={{ mx: 1, visibility: rules[key] === mask ? "visible" : "hidden" }} />
            <ListItemText primary={t(`discussion.${role}`)} />
          </MenuItem>
        ))}
        <Divider />
        <ListSubheader disableSticky sx={{ lineHeight: "32px", fontSize: 13 }}>
          {t("discussion.custom")}
        </ListSubheader>
        {labels.map((label, i) =>
          !canSetPermission(sharePermissions[i], !!single, guest, restrictGuests) ? null : (
            <MenuItem
              key={label}
              divider={i < labels.length - 1}
              sx={{
                width: 340,
                maxWidth: "calc(100vw - 32px)",
                whiteSpace: "normal",
                alignItems: "flex-start",
                gap: 1,
              }}
              onClick={() => change({ ...rules, [key]: togglePermission(rules[key], i) })}
            >
              <Checkbox
                tabIndex={-1}
                slotProps={{ input: { "aria-label": label } }}
                checked={!!(rules[key] & (1 << i))}
              />
              <ListItemText primary={label} secondary={hints[i]} />
            </MenuItem>
          ),
        )}
      </Menu>
    </Box>
  );
}
type RulesNames = Record<string, string>;
