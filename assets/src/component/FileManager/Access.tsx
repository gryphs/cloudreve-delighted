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
import { Close, Public, People, PersonOutline, ArrowDropDown } from "@mui/icons-material";
import { useAppDispatch } from "../../redux/hooks";
import { getSearchUser } from "../../api/api";
import { send } from "../../api/request";

export type Rules = Record<string, number>;
const common = { guest: "匿名访客", everyone: "其他所有人" };
const labels = ["查看", "创建", "修改", "删除"];
const hints = [
  "查看内容、元数据和子文件列表。",
  "在目录中创建或上传新文件。",
  "重命名、编辑元数据和更新文件内容。",
  "将文件或目录移入回收站。",
];
export default function Access({
  value,
  change,
  single,
}: {
  value?: Rules;
  change: (r: Rules) => void;
  single?: boolean;
}) {
  const rules = value ?? { guest: 1, everyone: 1 };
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
        size="small"
        value={null}
        options={options.filter((k) => !(k in rules))}
        getOptionLabel={(k) => names[k] ?? k}
        onInputChange={(_, v) => setQuery(v)}
        onChange={(_, v) => {
          if (v) change({ ...rules, [v]: 1 });
        }}
        renderInput={(params) => <TextField {...params} variant="filled" placeholder="搜索用户或用户组…" />}
      />
      {[false, true].map((general) => {
        const keys = Object.keys(rules).filter((k) => k in common === general);
        return keys.length ? (
          <Box key={String(general)}>
            <Typography fontWeight={600} variant="body2" sx={{ mt: 2 }}>
              {general ? "常规访问权限" : "精确访问权限"}
            </Typography>
            {keys.map((k) => (
              <Box display="flex" key={k} alignItems="center">
                <Avatar
                  sx={{
                    width: 32,
                    height: 32,
                    bgcolor: k === "guest" ? "grey.500" : general ? "info.main" : "success.main",
                  }}
                >
                  {k === "everyone" ? <Public /> : k.startsWith("group:") ? <People /> : <PersonOutline />}
                </Avatar>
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
                        {labels.filter((_, i) => rules[k] & (1 << i)).join(" · ") || "无权限"}
                        <ArrowDropDown fontSize="small" sx={{ verticalAlign: "middle" }} />
                      </>
                    }
                  />
                </ListItemButton>
                <IconButton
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
      <Menu open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}>
        {labels.map((label, i) =>
          (single && (i === 1 || i === 3)) ||
          (key === "guest" && i > 0 && SessionManager.currentUserGroup()?.restrict_guests) ? null : (
            <MenuItem
              key={label}
              sx={{ maxWidth: 300, whiteSpace: "normal" }}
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
