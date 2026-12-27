import { useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ListItemText,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { send } from "../../api/request";
import { useAppDispatch } from "../../redux/hooks";
import { useLocation } from "react-router-dom";

type Row = {
  id: number;
  actor: number;
  target: number;
  created_at: string;
  action?: string;
  status?: number;
  reason?: string;
  detail?: string;
  kind?: string;
  resolved?: boolean;
};
const labels: Record<string, string> = {
  create: "创建文件",
  modify: "更新文件内容",
  rename: "重命名",
  move: "移动文件",
  delete: "删除文件",
};
export default function Activity({ file }: { file?: string }) {
  const reports = useLocation().pathname === "/admin/abuse";
  const [items, set] = useState<Row[]>([]);
  const [detail, select] = useState<Row>();
  const [filter, search] = useState("");
  const [page, go] = useState<number[]>([]);
  const dispatch = useAppDispatch();
  const endpoint = file ? "/file/activity/" + file : reports ? "/admin/abuse" : "/admin/activity";
  const load = () =>
    dispatch(send<Row[]>(endpoint, { params: { before: page.at(-1), offset: page.length * 50, action: filter } })).then(
      (r) => set(r ?? []),
    );
  useEffect(() => {
    const timer = setTimeout(() => load(), 200);
    return () => clearTimeout(timer);
  }, [endpoint, page, filter]);
  return (
    <Box sx={{ p: file ? 0 : 3 }}>
      {!file && (
        <Typography variant="h5" gutterBottom>
          {reports ? "滥用举报" : "操作日志"}
        </Typography>
      )}
      {!reports && (
        <TextField
          size="small"
          placeholder="筛选操作"
          value={filter}
          onChange={(e) => {
            search(e.target.value);
            go([]);
          }}
        />
      )}
      <List>
        {items.map((r) => (
          <ListItemButton key={r.id} onClick={() => select(r)}>
            <ListItemText
              primary={r.reason ?? labels[r.action!] ?? r.action}
              secondary={
                new Date(r.created_at).toLocaleString() +
                " · " +
                (r.actor ? "用户 #" + r.actor : "匿名访客") +
                (r.target ? " · " + (r.kind ?? "文件") + " #" + r.target : "")
              }
            />
            <Chip
              size="small"
              label={reports ? (r.resolved ? "已处理" : "待处理") : r.status ? "错误 " + r.status : "成功"}
            />
          </ListItemButton>
        ))}
      </List>
      {!items.length && <Typography color="text.secondary">暂无记录</Typography>}
      <Button disabled={!page.length} onClick={() => go(page.slice(0, -1))}>
        上一页
      </Button>
      <Button disabled={items.length < 50} onClick={() => go([...page, items.at(-1)!.id])}>
        下一页
      </Button>
      <Dialog fullWidth open={!!detail} onClose={() => select(undefined)}>
        <DialogTitle>{reports ? "举报详情" : "事件详情"}</DialogTitle>
        <DialogContent>
          {detail && (
            <Stack spacing={2}>
              <Typography>{detail.detail ?? detail.action}</Typography>
              <Box component="pre" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 13 }}>
                {JSON.stringify(detail, null, 2)}
              </Box>
              {reports && !detail.resolved && (
                <Button
                  onClick={async () => {
                    await dispatch(send(endpoint + "/" + detail.id, { method: "PATCH" }));
                    select(undefined);
                    load();
                  }}
                >
                  标记为已处理
                </Button>
              )}
            </Stack>
          )}
        </DialogContent>
      </Dialog>
    </Box>
  );
}
