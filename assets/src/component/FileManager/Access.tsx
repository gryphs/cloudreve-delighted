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
  const permissionText = sharePermissions.map((permission) => {
    const key = `${permission === "comment" ? "discussion" : "delighted"}.${permission}`;
    return { label: t(key), hint: t(`${key}Hint`) };
  });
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
    <Box className="delighted-interactions" sx={{ pb: 1 }}>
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
        const heading = t(general ? "delighted.general" : "delighted.precise");
        return keys.length ? (
          <Box key={String(general)} role="group" aria-label={heading} sx={{ mt: 2 }}>
            <Typography component="h3" variant="body2" fontWeight={600} sx={{ mb: 0.5 }}>
              {heading}
            </Typography>
            {keys.map((k) => (
              <Box className="delighted-enter" display="flex" key={k} alignItems="center" minHeight={56}>
                {!general && !k.startsWith("group:") ? (
                  <UserAvatar
                    uid={k}
                    sx={{ width: 40, height: 40 }}
                    onUserLoaded={(u) => setNames((all) => ({ ...all, [k]: u.nickname }))}
                  />
                ) : (
                  <Avatar
                    sx={{
                      width: 40,
                      height: 40,
                      bgcolor: k === "guest" ? "grey.500" : general ? "info.main" : "success.main",
                    }}
                  >
                    {k === "everyone" ? <Globe /> : k.startsWith("group:") ? <People /> : <PersonOutline />}
                  </Avatar>
                )}
                <ListItemButton
                  dense
                  sx={{ minWidth: 0, px: 1.5, py: 0.75 }}
                  onClick={(e) => {
                    setKey(k);
                    setAnchor(e.currentTarget);
                  }}
                >
                  <ListItemText
                    primary={labelFor(k)}
                    slotProps={{
                      primary: { variant: "body2", noWrap: true },
                      secondary: { variant: "caption", sx: { display: "block", overflowWrap: "anywhere" } },
                    }}
                    secondary={
                      <>
                        {permissionText
                          .filter((_, i) => rules[k] & (1 << i))
                          .map(({ label }) => label)
                          .join(" · ") || t("delighted.noAccess")}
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
        className="delighted-interactions"
        open={!!anchor}
        anchorEl={anchor}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        onClose={() => setAnchor(null)}
        slotProps={{
          paper: {
            elevation: 4,
            sx: { width: 360, maxWidth: "calc(100% - 32px)", borderRadius: 1 },
          },
          list: {
            "aria-label": t("discussion.accessFor", { name: labelFor(key) }),
            sx: {
              py: 0,
              "& .MuiMenuItem-root": {
                mx: 0,
                px: { xs: 1.5, sm: 2 },
                borderRadius: 0,
                gap: { xs: 1, sm: 1.5 },
                whiteSpace: "normal",
                overflowWrap: "anywhere",
              },
              "& .MuiMenuItem-root + .MuiDivider-root": { my: 0 },
            },
          },
        }}
      >
        {presets.map(({ role, mask }) => (
          <MenuItem
            key={role}
            role="menuitemradio"
            aria-checked={rules[key] === mask}
            selected={rules[key] === mask}
            dense
            onClick={() => change({ ...rules, [key]: mask })}
            sx={{ minHeight: 40 }}
          >
            <Box sx={{ width: 36, display: "grid", placeItems: "center", flexShrink: 0 }}>
              <CheckRounded fontSize="small" sx={{ visibility: rules[key] === mask ? "visible" : "hidden" }} />
            </Box>
            <ListItemText primary={t(`discussion.${role}`)} slotProps={{ primary: { variant: "body2" } }} />
          </MenuItem>
        ))}
        <Divider />
        {permissionText.map(({ label, hint }, i) =>
          !canSetPermission(sharePermissions[i], !!single, guest, restrictGuests) ? null : (
            <MenuItem
              key={sharePermissions[i]}
              divider
              sx={{ minHeight: 60, py: 1.25, "&:last-child": { borderBottom: 0 } }}
              onClick={() => change({ ...rules, [key]: togglePermission(rules[key], i) })}
            >
              <Checkbox
                size="small"
                tabIndex={-1}
                slotProps={{ input: { "aria-label": label } }}
                checked={!!(rules[key] & (1 << i))}
                sx={{ p: 1, flexShrink: 0 }}
              />
              <ListItemText
                primary={label}
                secondary={hint}
                sx={{ my: 0 }}
                slotProps={{
                  primary: { variant: "body2", sx: { lineHeight: 1.5 } },
                  secondary: { variant: "caption", sx: { display: "block", lineHeight: 1.65 } },
                }}
              />
            </MenuItem>
          ),
        )}
      </Menu>
    </Box>
  );
}
type RulesNames = Record<string, string>;
