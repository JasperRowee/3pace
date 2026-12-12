import { Button, Switch } from "@3pace/ui";
import { Globe, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { MaskedVaultKeyClient, UserSettingsClient } from "../../lib/api.ts";
import { loginVaultApi, type SavedSiteCredentialItem } from "../../lib/loginVaultApi.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

export function SecurityVaultTab({
  settings,
  vaultKeys,
  onPatchSettings,
  onAddKey,
  onDeleteKey,
}: {
  settings: UserSettingsClient;
  vaultKeys: MaskedVaultKeyClient[];
  onPatchSettings: (patch: Record<string, unknown>) => Promise<void>;
  onAddKey: (name: string, value: string) => Promise<string | null>;
  onDeleteKey: (id: string) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyValue, setKeyValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [siteCreds, setSiteCreds] = useState<SavedSiteCredentialItem[]>([]);
  const [removingOrigin, setRemovingOrigin] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loginVaultApi.listSiteCredentials().then((items) => {
      if (active) setSiteCreds(items);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleRemoveSiteCred = async (origin: string) => {
    setRemovingOrigin(origin);
    try {
      const res = await loginVaultApi.removeSiteCredential(origin);
      if (res.ok) {
        setSiteCreds((prev) => prev.filter((item) => item.origin !== origin));
      }
    } finally {
      setRemovingOrigin(null);
    }
  };

  const handleAdd = async () => {
    if (!keyName.trim() || !keyValue.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const error = await onAddKey(keyName.trim(), keyValue.trim());
      if (error) {
        setErr(error);
      } else {
        setKeyName("");
        setKeyValue("");
        setAdding(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup title="权限边界">
        <SettingsRow
          title="macOS 系统级应用权限（磁盘 / 辅助功能 / 录屏 / 语音）"
          description="集中检测与一键申请全部 7 项 macOS 隐私与本机运行权限"
          control={
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "permissions" } }));
              }}
            >
              前往系统权限
            </Button>
          }
        />
        <SettingsRow
          title="Bot 看东西不用问我"
          description="只限已分享的文档、表格和小程序只读页面"
          control={
            <Switch
              checked={settings.security.readDefaultAllow}
              onChange={(v) => void onPatchSettings({ security: { readDefaultAllow: v } })}
            />
          }
        />
        <SettingsRow
          title="改写文件、跑敏感命令前先问我"
          description="弹出交互卡片等待你确认"
          control={
            <Switch
              checked={settings.security.writeConfirmCard}
              onChange={(v) => void onPatchSettings({ security: { writeConfirmCard: v } })}
            />
          }
        />
        <SettingsRow
          title="在别人的群里隔离我的私事"
          description="不携带私聊记忆与私有文件"
          control={
            <Switch
              checked={settings.security.shieldPrivateMem}
              onChange={(v) => void onPatchSettings({ security: { shieldPrivateMem: v } })}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title="密钥保险箱" hint="仅存本机">
        <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
          {vaultKeys.length === 0 && !adding ? (
            <div className="py-3" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
              尚未保存外部服务密钥
            </div>
          ) : null}

          {vaultKeys.map((k) => (
            <div key={k.id} className="flex items-center justify-between py-2.5" style={{ borderColor: "var(--edge-hairline)" }}>
              <div className="min-w-0">
                <span className="font-mono-code" style={{ fontSize: 12.5, fontWeight: 550 }}>{k.name}</span>
                <span className="font-mono-code ml-2.5" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{k.hint}</span>
              </div>
              <Button size="xs" variant="ghost" onClick={() => void onDeleteKey(k.id)}>
                <Trash2 size={13} />
              </Button>
            </div>
          ))}

          {adding ? (
            <div className="flex flex-col gap-2.5 py-3">
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  autoFocus
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  placeholder="名称（如 GITHUB_TOKEN）"
                  className="tp-input font-mono-code"
                  style={{ fontSize: 12 }}
                />
                <input
                  type="password"
                  value={keyValue}
                  onChange={(e) => setKeyValue(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleAdd()}
                  placeholder="密钥内容"
                  className="tp-input font-mono-code"
                  style={{ fontSize: 12 }}
                />
              </div>
              {err ? <div style={{ fontSize: 11.5, color: "var(--status-danger)" }}>{err}</div> : null}
              <div className="flex justify-end gap-1.5">
                <Button size="xs" variant="ghost" onClick={() => setAdding(false)}>取消</Button>
                <Button size="xs" variant="primary" disabled={busy || !keyName.trim() || !keyValue.trim()} onClick={() => void handleAdd()}>
                  保存密钥
                </Button>
              </div>
            </div>
          ) : (
            <div className="py-2.5">
              <Button size="xs" variant="ghost" onClick={() => setAdding(true)}>
                <Plus size={13} /> 添加密钥
              </Button>
            </div>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup title="已保存的网站登录凭据" hint="仅存本机加密保险箱">
        <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
          {siteCreds.length === 0 ? (
            <div className="py-3" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
              尚未保存网站登录凭据
            </div>
          ) : (
            siteCreds.map((cred) => (
              <div
                key={cred.origin}
                className="flex items-center justify-between gap-2 py-2.5"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Globe size={13} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />
                  <div className="min-w-0">
                    <div className="truncate font-mono-code" style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                      {cred.origin}
                    </div>
                    <div className="truncate" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {cred.username ? `${cred.username} · ` : ""}
                      保存于 {new Date(cred.savedAt).toLocaleDateString()}
                    </div>
                  </div>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={removingOrigin === cred.origin}
                  onClick={() => void handleRemoveSiteCred(cred.origin)}
                  title="清除此站点凭据"
                >
                  <Trash2 size={13} />
                  清除
                </Button>
              </div>
            ))
          )}
        </div>
      </SettingsGroup>
    </div>
  );
}
