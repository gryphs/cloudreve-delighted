import { useTranslation } from "react-i18next";
import UserAvatar from "../Common/User/UserAvatar";
import Globe from "../Icons/Globe";
import SessionManager from "../../session";
import { useState, useEffect } from "react";
import {
  Autocomplete,
  Avatar,
  Box,
  Checkbox,
  IconButton,
  ListItemButton,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { Close, People, PersonOutline, ArrowDropDown } from "@mui/icons-material";
import { useAppDispatch } from "../../redux/hooks";
import { getSearchUser } from "../../api/api";
import { send } from "../../api/request";

export type Rules = Record<string, number>;
const permissions = ["view", "create", "modify", "remove"];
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
  const common: RulesNames = { guest: t("delighted.guest"), everyone: t("delighted.everyone") };
  const labels = permissions.map((p) => t("delighted." + p));
  const hints = permissions.map((p) => t("delighted." + p + "Hint"));
  const rules = value && Object.keys(value).length ? value : { guest: 1, everyone: 1 };
  const dispatch = useAppDispatch();
  const [key, setKey] = useState("");
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [names, setNames] = useState<Record<string, string>>(common);
  const [options, setOptions] = useState<string[]>([]);
  const [groups, setGroups] = useState<RulesNames>({});
  useEffect(() => {
    dispatch(send<RulesNames>("/file/groups"))
      .then((g) => {
        setGroups(g);
        setNames((n) => ({ ...n, ...g }));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      const users = query.trim().length >= 2 ? await dispatch(getSearchUser(query.trim())).catch(() => []) : [];
      if (!active) return;
      const matches = Object.fromEntries(users.map((u) => [u.id, u.nickname]));
      setNames((n) => ({ ...n, ...matches }));
      setOptions([...Object.keys({ ...common, ...groups }), ...Object.keys(matches)]);
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, groups]);
  return (
    <Box sx={{ pb: 1 }}>
      <Autocomplete
        size="medium"
        value={null}
        options={options.filter((k) => !(k in rules))}
        getOptionLabel={(k) => names[k] ?? k}
        onInputChange={(_, v) => setQuery(v)}
        onChange={(_, v) => {
          if (v) change({ ...rules, [v]: 1 });
        }}
        renderInput={(params) => (
          <TextField {...params} variant="filled" hiddenLabel placeholder={t("delighted.searchPeople")} />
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
                  onClick={(e) => {
                    setKey(k);
                    setAnchor(e.currentTarget);
                  }}
                >
                  <ListItemText
                    primary={names[k] ?? k}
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
      >
        {labels.map((label, i) =>
          (single && (i === 1 || i === 3)) ||
          (key === "guest" && i > 0 && SessionManager.currentUserGroup()?.restrict_guests) ? null : (
            <MenuItem
              key={label}
              divider={i < labels.length - 1}
              sx={{ width: 340, maxWidth: "100%", whiteSpace: "normal", alignItems: "flex-start", gap: 1 }}
              onClick={() => {
                const next = rules[key] ^ (1 << i);
                change({ ...rules, [key]: i === 0 ? next & 1 : next | 1 });
              }}
            >
              <Checkbox checked={!!(rules[key] & (1 << i))} />
              <ListItemText primary={label} secondary={hints[i]} />
            </MenuItem>
          ),
        )}
      </Menu>
    </Box>
  );
}
type RulesNames = Record<string, string>;
