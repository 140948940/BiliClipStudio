import { useCallback, useEffect, useState } from 'react';
import { Alert, App as AntdApp, Button, Input, Modal, Tabs, Tag } from 'antd';
import { CheckCircle2, KeyRound, LogOut, QrCode, RefreshCw, ShieldCheck } from 'lucide-react';
import QRCode from 'qrcode';
import { formatIpcError, getTauriApiClient } from '../services/tauriApi';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { STUDIO_TOKENS } from '../theme/antdTheme';
import type { BiliCookieCheckResult } from '../types/ipc';

/** B 站账号登录弹窗 Props。 */
export interface BiliLoginModalProps {
  open: boolean;
  onClose: () => void;
}

/** B 站账号登录弹窗：支持官方 App 扫码登录与手动 Cookie (SESSDATA) 登录，以解锁原画 1080P/60fps 高清直播流。 */
export function BiliLoginModal({ open, onClose }: BiliLoginModalProps): JSX.Element {
  const { message } = AntdApp.useApp();
  const biliAuth = useWorkspaceStore((s) => s.biliAuth);
  const setBiliAuth = useWorkspaceStore((s) => s.setBiliAuth);

  const [qrImageUrl, setQrImageUrl] = useState<string>('');
  const [qrKey, setQrKey] = useState<string>('');
  const [qrStatusText, setQrStatusText] = useState('点击加载二维码');
  const [qrLoading, setQrLoading] = useState(false);
  const [cookieInput, setCookieInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [checkingCookie, setCheckingCookie] = useState(false);
  const [cookieCheckResult, setCookieCheckResult] = useState<BiliCookieCheckResult | null>(null);

  const loadQrCode = useCallback(async (): Promise<void> => {
    setQrLoading(true);
    setQrStatusText('正在申请 B 站官方登录二维码...');
    try {
      const session = await getTauriApiClient().generateBiliQr();
      const dataUrl = await QRCode.toDataURL(session.url, { width: 200, margin: 1 });
      setQrImageUrl(dataUrl);
      setQrKey(session.qrcodeKey);
      setQrStatusText('请使用哔哩哔哩手机 App 扫描二维码');
    } catch (err) {
      setQrStatusText(`获取二维码失败：${formatIpcError(err)}`);
    } finally {
      setQrLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && !biliAuth.loggedIn) {
      void loadQrCode();
    }
  }, [open, biliAuth.loggedIn, loadQrCode]);

  useEffect(() => {
    if (!open || biliAuth.loggedIn || !qrKey) {
      return;
    }
    let stopped = false;
    const timer = window.setInterval(() => {
      void (async () => {
        if (stopped) {
          return;
        }
        try {
          const res = await getTauriApiClient().pollBiliQr(qrKey);
          if (stopped) {
            return;
          }
          setQrStatusText(res.message);
          if (res.status === 'confirmed' && res.auth) {
            setBiliAuth(res.auth);
            message.success(`B 站登录成功：${res.auth.uname ?? '已登录'}，已解锁原画高清直播源`);
            stopped = true;
            onClose();
          } else if (res.status === 'expired') {
            stopped = true;
          }
        } catch (err) {
          setQrStatusText(`轮询异常：${formatIpcError(err)}`);
        }
      })();
    }, 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [open, biliAuth.loggedIn, qrKey, setBiliAuth, message, onClose]);

  const handleCookieSubmit = async (): Promise<void> => {
    if (!cookieInput.trim()) {
      message.warning('请粘贴包含 SESSDATA 的 B 站 Cookie 字符串');
      return;
    }
    setSubmitting(true);
    try {
      const auth = await getTauriApiClient().loginBiliCookie(cookieInput.trim());
      setBiliAuth(auth);
      setCookieInput('');
      message.success(`登录成功：${auth.uname ?? 'B站用户'}，已解锁原画高清直播流`);
      onClose();
    } catch (err) {
      message.error(`Cookie 登录失败：${formatIpcError(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckCookieValid = async (): Promise<void> => {
    setCheckingCookie(true);
    try {
      const res = await getTauriApiClient().checkBiliCookieValid();
      setCookieCheckResult(res);
      if (res.valid) {
        setBiliAuth(res.auth);
        message.success(res.message);
      } else if (res.expired) {
        message.warning(res.message);
      } else {
        message.info(res.message);
      }
    } catch (err) {
      message.error(`检测 Cookie 状态失败：${formatIpcError(err)}`);
    } finally {
      setCheckingCookie(false);
    }
  };

  const handleLogout = async (): Promise<void> => {
    setSubmitting(true);
    try {
      const auth = await getTauriApiClient().logoutBili();
      setBiliAuth(auth);
      setCookieCheckResult(null);
      setQrKey('');
      setQrImageUrl('');
      message.info('已退出 B 站账号并清除本地保存的 Cookie');
    } catch (err) {
      message.error(`退出登录失败：${formatIpcError(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={440}
      title="B 站账号登录（解锁 1080P 原画高清直播源）"
      destroyOnHidden
    >
      {biliAuth.loggedIn ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '8px 0' }}>
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              backgroundColor: STUDIO_TOKENS.bgContainer,
              borderStyle: 'solid',
              borderWidth: 1,
              borderColor: STUDIO_TOKENS.borderSubtle,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={15} color={STUDIO_TOKENS.statusSuccess} />
                {biliAuth.uname ?? '已登录用户'}
              </div>
              <div className="bc-tabular" style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary, marginTop: 4 }}>
                UID: {biliAuth.uid ?? '-'} · 录制时自动携带登录态请求原画流 (qn=10000)
              </div>
            </div>
            <Tag color="magenta" style={{ margin: 0 }}>
              {biliAuth.vipStatus === 1 ? '大会员' : '原画就绪'}
            </Tag>
          </div>

          {cookieCheckResult && (
            <Alert
              type={cookieCheckResult.valid ? 'success' : 'error'}
              showIcon
              data-testid="bili-cookie-check-alert"
              message={cookieCheckResult.message}
              description={`检测时间：${cookieCheckResult.checkedAt}`}
              action={
                cookieCheckResult.expired ? (
                  <Button size="small" type="primary" onClick={() => void handleLogout()}>
                    重新登录
                  </Button>
                ) : undefined
              }
            />
          )}

          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              type="primary"
              ghost
              icon={<ShieldCheck size={13} />}
              loading={checkingCookie}
              onClick={() => void handleCheckCookieValid()}
              data-testid="check-bili-cookie-btn"
              style={{ flex: 1 }}
            >
              检测 Cookie 是否过期
            </Button>
            <Button danger icon={<LogOut size={13} />} loading={submitting} onClick={() => void handleLogout()}>
              退出登录
            </Button>
          </div>
        </div>
      ) : (
        <Tabs
          defaultActiveKey="qr"
          items={[
            {
              key: 'qr',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <QrCode size={13} />
                  App 扫码登录（推荐）
                </span>
              ),
              children: (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '6px 0' }}>
                  {qrImageUrl ? (
                    <img
                      src={qrImageUrl}
                      alt="B站登录二维码"
                      style={{ width: 196, height: 196, borderRadius: 8, background: '#fff', padding: 6 }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 196,
                        height: 196,
                        borderRadius: 8,
                        backgroundColor: STUDIO_TOKENS.bgContainer,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 12,
                        color: STUDIO_TOKENS.textSecondary,
                      }}
                    >
                      加载中...
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: STUDIO_TOKENS.brandCyan, textAlign: 'center' }}>
                    {qrStatusText}
                  </div>
                  <Button size="small" icon={<RefreshCw size={12} />} loading={qrLoading} onClick={() => void loadQrCode()}>
                    刷新二维码
                  </Button>
                </div>
              ),
            },
            {
              key: 'cookie',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <KeyRound size={13} />
                  Cookie (SESSDATA) 登录
                </span>
              ),
              children: (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '6px 0' }}>
                  <div style={{ fontSize: 11, color: STUDIO_TOKENS.textSecondary }}>
                    在浏览器打开 live.bilibili.com 后复制请求头中的 Cookie（至少包含 SESSDATA=...），仅保存于本地工作目录。
                  </div>
                  <Input.TextArea
                    rows={4}
                    placeholder="SESSDATA=xxxx; bili_jct=xxxx; DedeUserID=xxxx"
                    value={cookieInput}
                    onChange={(e) => setCookieInput(e.target.value)}
                    data-testid="bili-cookie-textarea"
                  />
                  <Button type="primary" loading={submitting} onClick={() => void handleCookieSubmit()} data-testid="bili-cookie-submit-btn">
                    校验并保存登录态
                  </Button>
                </div>
              ),
            },
          ]}
        />
      )}
    </Modal>
  );
}
