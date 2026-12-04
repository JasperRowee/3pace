import { useEffect, useState } from "react";
import { SITE_CONFIG, fetchLiveGitHubData, getInitialSiteData, type LiveSiteData } from "../config/site.ts";
import { useLang } from "../i18n/useLang.ts";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";

export function PrivacyPage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());

  useEffect(() => {
    document.title = zh ? "隐私政策 — 3pace" : "Privacy Policy — 3pace";
  }, [zh]);

  useEffect(() => {
    let active = true;
    void fetchLiveGitHubData(siteData).then((next) => {
      if (active) setSiteData(next);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <>
      <SiteHeader
        activePage="privacy"
        lang={lang}
        onToggleLang={() => setLang(zh ? "en" : "zh")}
        siteData={siteData}
      />

      <main className="legal-wrap">
        <article className="legal-card legal-prose">
          {zh ? (
            <>
              <h1>隐私政策</h1>
              <div className="legal-meta">
                生效日期：{SITE_CONFIG.privacyUpdatedAtZh} · 适用于 3pace（macOS 桌面端、iOS 伴侣端及本官网）
              </div>

              <nav className="legal-toc" aria-label="目录">
                <a href="#summary">核心承诺</a>
                <a href="#storage">数据存放在哪里</a>
                <a href="#collection">信息收集声明</a>
                <a href="#transfers">数据流向清单</a>
                <a href="#remote">远程控制 Mac</a>
                <a href="#permissions">系统权限说明</a>
                <a href="#deletion">保留与删除</a>
                <a href="#contact">联系我们</a>
              </nav>

              <div id="summary" className="legal-callout">
                <strong>一句话说明：3pace 没有云端账号系统，不接入任何广告、统计或行为追踪 SDK。</strong>
                你的聊天记录、项目文档、表格、定时任务以及填写的密钥均保存在你自己的设备上；开发者没有存储用户内容的服务器，也无法查看你的任何内容。
              </div>

              <h2 id="storage">1. 你的数据存放在哪里</h2>
              <ul>
                <li>
                  <strong>macOS 桌面端：</strong>所有会话消息、项目文档、表格、Bot 配置、定时任务及 API Key 均默认保存在你 Mac 本机的 <code>~/.3pace</code> 目录中，完全归你掌控。
                </li>
                <li>
                  <strong>iOS 伴侣端：</strong>iPhone 应用作为你个人 Mac 的加密伴侣客户端，直接连接你自己的 Mac 读取数据，并仅在手机本地缓存最近记录以便离线浏览。该缓存仅存于你的 iPhone，不会上传至开发者。
                </li>
              </ul>

              <h2 id="collection">2. 我们收集哪些个人信息</h2>
              <p>
                <strong>我们不收集任何个人身份信息或使用行为数据。</strong>3pace 不含第三方数据分析、广告投放、设备指纹或静默崩溃上报组件。
              </p>

              <h2 id="transfers">3. 哪些数据会在你使用特定功能时离开设备</h2>
              <p>仅当你主动触发以下功能时，对应数据才会直接发送至你选择的服务方：</p>
              <div className="legal-table-wrap">
                <table className="legal-table">
                  <thead>
                    <tr>
                      <th style={{ width: "20%" }}>功能场景</th>
                      <th style={{ width: "40%" }}>传输内容</th>
                      <th style={{ width: "40%" }}>接收方与保护方式</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>与 AI 模型对话</td>
                      <td>你发送的消息及主动附加的文件、文档上下文</td>
                      <td>你自行登录或配置密钥的 AI 服务商（如 Anthropic Claude、OpenAI ChatGPT、Google Gemini），通过你本机直发，适用对应服务商的隐私政策。</td>
                    </tr>
                    <tr>
                      <td>iOS 推送通知（可选）</td>
                      <td>设备推送令牌（APNs Token）、事件类型（如新回复/待审批）与会话 ID；<strong>不包含任何消息正文</strong></td>
                      <td>Apple 推送通知服务（APNs）。通知仅展示通用提示语，关闭推送或卸载 App 后令牌自动失效清除。</td>
                    </tr>
                    <tr>
                      <td>跨网直连 Mac（可选）</td>
                      <td>设备节点标识与加密隧道握手信息，应用数据全程加密</td>
                      <td>Tailscale 加密私有网络，仅用于打通你本人手机与 Mac 之间的直连通道。</td>
                    </tr>
                    <tr>
                      <td>好友点对点聊天（可选）</td>
                      <td>你主动发送给好友的消息、附件或分享名片，全程端到端加密</td>
                      <td>直连目标好友设备；网络受限时可能经由 Iroh 加密中继转发，中继节点无法解密内容。</td>
                    </tr>
                    <tr>
                      <td>版本更新检查</td>
                      <td>标准 HTTPS 请求（不含用户数据）</td>
                      <td>GitHub Releases，仅用于读取最新版本号与安装包信息。</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <h2 id="remote">4. 远程控制 Mac 隐私与安全说明</h2>
              <p>
                「远程控制 Mac」默认关闭，仅在你于电脑端明确开启后生效。实时屏幕画面与虚拟触控板/键盘指令仅在你自己的 iPhone 与 Mac 之间通过局域网或加密隧道点对点传输，<strong>不会经过任何第三方云端服务器，也不会进行云端录制或留存</strong>。你可随时在 Mac 端一键关闭。
              </p>

              <h2 id="permissions">5. 系统权限说明</h2>
              <ul>
                <li><strong>iOS 相机：</strong>仅用于扫描你电脑屏幕上的配对二维码或好友名片二维码，不拍照、不保存画面。</li>
                <li><strong>iOS 本地网络：</strong>用于发现并直连同一局域网下的你本人的 Mac 宿主机。</li>
                <li><strong>iOS 相册：</strong>仅在你主动选择图片发送或更换头像时读取所选图片，发送至你的个人 Mac。</li>
                <li><strong>iOS 通知：</strong>用于提醒新回复或待审批任务，可随时在系统设置关闭。</li>
                <li><strong>macOS 屏幕录制与辅助功能（可选）：</strong>仅在你主动开启「远程控制 Mac」时用于向你的手机传输本机画面并执行你发起的键鼠指令。</li>
              </ul>

              <h2 id="deletion">6. 数据保留与彻底删除</h2>
              <ul>
                <li>你的数据保留周期完全由你自行决定。</li>
                <li>在 Mac 上退出并删除 3pace 及 <code>~/.3pace</code> 目录即可彻底清除所有本地数据。</li>
                <li>在 iPhone 上卸载 3pace App 即可清除全部本地缓存与配对凭据。</li>
              </ul>

              <h2>7. 儿童隐私</h2>
              <p>3pace 不面向 13 周岁以下儿童提供服务，我们也不会有意收集儿童的任何个人信息。</p>

              <h2>8. 官网 Cookie 与托管说明</h2>
              <p>本官网为纯静态站点，不使用追踪 Cookie，仅在浏览器本地存储（localStorage）记住你的语言偏好。</p>

              <h2 id="contact">9. 联系我们</h2>
              <p>
                如对本隐私政策有任何疑问、建议或数据合规咨询，请通过以下方式联系开发者：
              </p>
              <ul>
                <li>
                  电子邮箱：<a href={`mailto:${SITE_CONFIG.contactEmail}`} style={{ textDecoration: "underline", color: "var(--ink)" }}>{SITE_CONFIG.contactEmail}</a>
                </li>
                <li>
                  GitHub Issues：<a href={`${SITE_CONFIG.githubUrl}/issues`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline", color: "var(--ink)" }}>{SITE_CONFIG.githubUrl}/issues</a>
                </li>
              </ul>
            </>
          ) : (
            <>
              <h1>Privacy Policy</h1>
              <div className="legal-meta">
                Effective Date: {SITE_CONFIG.privacyUpdatedAtEn} · Applies to 3pace (macOS, iOS) and this website
              </div>

              <nav className="legal-toc" aria-label="Contents">
                <a href="#summary">Summary</a>
                <a href="#storage">Data Storage</a>
                <a href="#collection">Collection</a>
                <a href="#transfers">Data Flows</a>
                <a href="#remote">Remote Control</a>
                <a href="#permissions">Permissions</a>
                <a href="#deletion">Deletion</a>
                <a href="#contact">Contact</a>
              </nav>

              <div id="summary" className="legal-callout">
                <strong>In short: 3pace has no cloud accounts, no analytics, no ads, and no tracking.</strong> Your conversations, docs, sheets, routines, and API keys stay on your own devices. The developer operates no user-content servers and cannot read your data.
              </div>

              <h2 id="storage">1. Where Your Data Lives</h2>
              <ul>
                <li>
                  <strong>macOS Desktop App:</strong> Chats, docs, sheets, bot profiles, routines, and API keys are stored locally on your Mac inside <code>~/.3pace</code>.
                </li>
                <li>
                  <strong>iOS Companion App:</strong> Connects directly to your own Mac and keeps a local on-device cache for offline viewing. That cache never leaves your iPhone to developer servers.
                </li>
              </ul>

              <h2 id="collection">2. Information We Collect</h2>
              <p>
                <strong>We do not collect personal information or usage telemetry.</strong> 3pace includes zero analytics SDKs, advertising frameworks, or silent crash reporters.
              </p>

              <h2 id="transfers">3. When Data Leaves Your Device</h2>
              <p>Data leaves your device only when you actively invoke a feature below, sent solely to the stated destination:</p>
              <div className="legal-table-wrap">
                <table className="legal-table">
                  <thead>
                    <tr>
                      <th style={{ width: "22%" }}>Feature</th>
                      <th style={{ width: "38%" }}>Data Sent</th>
                      <th style={{ width: "40%" }}>Destination & Safeguards</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>AI Conversations</td>
                      <td>Messages and files/docs you explicitly attach</td>
                      <td>Your chosen AI provider (Anthropic Claude, OpenAI ChatGPT, Google Gemini) using your own CLI login or API key, governed by that provider&apos;s privacy policy.</td>
                    </tr>
                    <tr>
                      <td>iOS Push Notifications (Optional)</td>
                      <td>APNs device token, event category, and thread ID. <strong>Never includes message text.</strong></td>
                      <td>Apple Push Notification service (APNs). Notifications display generic alerts only; invalid tokens are purged automatically.</td>
                    </tr>
                    <tr>
                      <td>Remote Mac Access (Optional)</td>
                      <td>Encrypted peer connection metadata</td>
                      <td>Tailscale private encrypted mesh, establishing a direct encrypted tunnel between your iPhone and Mac.</td>
                    </tr>
                    <tr>
                      <td>Friend P2P Chat (Optional)</td>
                      <td>Messages, attachments, or profile cards you share — end-to-end encrypted</td>
                      <td>Directly to your friend&apos;s device (or via encrypted Iroh relay when NAT traversal requires it; relays cannot decrypt content).</td>
                    </tr>
                    <tr>
                      <td>Update Checks</td>
                      <td>Standard HTTPS request (no personal data)</td>
                      <td>GitHub Releases to read latest version metadata.</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <h2 id="remote">4. Remote Control Mac</h2>
              <p>
                Remote Control is disabled by default and requires explicit opt-in on your Mac. Screen frames and trackpad/keyboard input travel strictly between your iPhone and your Mac over LAN or encrypted tunnel. <strong>No frames are uploaded to cloud servers or recorded.</strong>
              </p>

              <h2 id="permissions">5. Platform Permissions</h2>
              <ul>
                <li><strong>iOS Camera:</strong> Used exclusively to scan Mac pairing QR codes or friend QR cards. No photos or video are stored.</li>
                <li><strong>iOS Local Network:</strong> Discovers and connects to your Mac host on your local Wi-Fi.</li>
                <li><strong>iOS Photos:</strong> Accesses only the specific images you pick to send or set as your avatar.</li>
                <li><strong>iOS Notifications:</strong> Delivers optional alerts for new replies or pending approvals.</li>
                <li><strong>macOS Screen Recording & Accessibility (Optional):</strong> Used only when you enable Remote Control to stream your own screen to your iPhone and forward your pointer/keyboard actions.</li>
              </ul>

              <h2 id="deletion">6. Retention & Deletion</h2>
              <ul>
                <li>You control retention completely on your own devices.</li>
                <li>Delete 3pace and remove <code>~/.3pace</code> on macOS to erase all desktop data permanently.</li>
                <li>Uninstall 3pace on iOS to wipe all mobile cache and pairing credentials.</li>
              </ul>

              <h2>7. Children&apos;s Privacy</h2>
              <p>3pace is not directed to children under 13, and we do not knowingly collect information from children.</p>

              <h2>8. Website Cookies</h2>
              <p>This static website uses no tracking cookies and stores only your selected language in browser localStorage.</p>

              <h2 id="contact">9. Contact Us</h2>
              <p>Questions about privacy or compliance? Reach us directly:</p>
              <ul>
                <li>
                  Email: <a href={`mailto:${SITE_CONFIG.contactEmail}`} style={{ textDecoration: "underline", color: "var(--ink)" }}>{SITE_CONFIG.contactEmail}</a>
                </li>
                <li>
                  GitHub Issues: <a href={`${SITE_CONFIG.githubUrl}/issues`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline", color: "var(--ink)" }}>{SITE_CONFIG.githubUrl}/issues</a>
                </li>
              </ul>
            </>
          )}
        </article>
      </main>

      <SiteFooter lang={lang} />
    </>
  );
}
