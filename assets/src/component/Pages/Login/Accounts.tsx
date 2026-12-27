import { Add, DeleteOutline } from "@mui/icons-material";
import { List, ListItem, ListItemButton, ListItemAvatar, ListItemText, IconButton, Chip, Avatar } from "@mui/material";
import { useState } from "react";
import dayjs from "dayjs";
import SessionManager from "../../../session";
import UserAvatar from "../../Common/User/UserAvatar";

export default function Accounts({ login }: { login?: (email: string) => void }) {
  const [accounts, setAccounts] = useState(SessionManager.savedAccounts());
  const choose = (email = "") => {
    if (login) {
      login(email);
      return;
    }
    SessionManager.selectAccount();
    location.assign("/session?add=1&email=" + encodeURIComponent(email));
  };
  return (
    <List dense disablePadding>
      {accounts.map(({ user, signedOut, token }) => {
        const expired = signedOut || !dayjs(token.refresh_expires).isAfter(dayjs());
        return (
          <ListItem
            key={user.id}
            disablePadding
            secondaryAction={
              <IconButton
                aria-label="移除账号"
                onClick={() => {
                  SessionManager.removeSession(user.id);
                  setAccounts(SessionManager.savedAccounts());
                }}
              >
                <DeleteOutline fontSize="small" />
              </IconButton>
            }
          >
            <ListItemButton
              onClick={() => {
                if (expired) return choose(user.email);
                SessionManager.selectAccount(user.id);
                const dest = new URLSearchParams(location.search).get("redirect");
                location.assign(
                  login && dest?.startsWith("/") && new URL(dest, location.href).origin === location.origin
                    ? dest
                    : "/home",
                );
              }}
            >
              <ListItemAvatar sx={{ minWidth: 44 }}>
                <UserAvatar sx={{ width: 32, height: 32 }} user={user} />
              </ListItemAvatar>
              <ListItemText
                primary={
                  <>
                    {user.nickname} {expired && <Chip size="small" label="未登录" />}
                  </>
                }
                secondary={user.email}
                sx={{ overflowWrap: "anywhere" }}
              />
            </ListItemButton>
          </ListItem>
        );
      })}
      <ListItemButton onClick={() => choose()}>
        <ListItemAvatar sx={{ minWidth: 44 }}>
          <Avatar sx={{ width: 32, height: 32 }}>
            <Add />
          </Avatar>
        </ListItemAvatar>
        <ListItemText primary="使用其他账号" />
      </ListItemButton>
    </List>
  );
}
