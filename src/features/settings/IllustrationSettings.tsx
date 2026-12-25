// 设置 → 外观 →「插画」：导入、预览、删除自己的插画，给每张图选用途（侧栏 / 背景 / 装裱）
// 和明暗（浅色 / 深色，缩略图左上角的小标签，点一下切换），以及各个展示位置的开关。
// 图片只存在这台电脑上（IndexedDB），不会上传，也不会进仓库或安装包。
import { useRef, useState } from "react";
import { Segmented, Switch } from "../../components/ui";
import { Icon } from "../../components/visual";
import {
  DEFAULT_BACKGROUND_ART,
  DEFAULT_PRINT_PLATES,
  DEFAULT_SIDEBAR_ART,
  deleteIllustration,
  ILLUSTRATION_ROLES,
  ILLUSTRATION_TONES,
  illustrationUrl,
  importIllustrations,
  pickToday,
  setIllustrationRole,
  setIllustrationTone,
  useIllustrations,
  useIllustrationSettings,
  useThemeTone,
  useToday,
} from "../../state/illustrations";

/** 设置行；disabled 只是视觉上变淡（还没导入图或总开关关着），开关本身仍可预先设置。 */
function Row({
  title,
  description,
  checked,
  disabled,
  onToggle,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={`scrow${disabled ? " illus-row-off" : ""}`}>
      <div className="scrow-l">
        <b>{title}</b>
        <small>{description}</small>
      </div>
      <div className="scrow-r">
        <Switch label={title} checked={checked} onToggle={onToggle} />
      </div>
    </div>
  );
}

export function IllustrationSettings() {
  const [settings, setSettings] = useIllustrationSettings();
  // 打开设置时就读库，这样即使总开关关着也能看到、管理已导入的图
  const { items, loaded } = useIllustrations(true);
  const day = useToday();
  const theme = useThemeTone();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  // 每个用途在当前主题下各有一张「今天」的图
  const todayIds = new Set(
    settings.enabled
      ? ILLUSTRATION_ROLES.map(
          (role) =>
            pickToday(items, role.value, theme, day, settings.shuffle)?.meta.id,
        ).filter(Boolean)
      : [],
  );
  const off = !settings.enabled;

  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setStatus(`正在导入 ${files.length} 张…`);
    try {
      const { added, failed } = await importIllustrations(Array.from(files));
      setStatus(
        failed > 0
          ? `已导入 ${added} 张，${failed} 张无法读取（格式不支持或文件已损坏）`
          : `已导入 ${added} 张`,
      );
    } catch (error) {
      setStatus(`导入失败：${String(error)}`);
    } finally {
      setBusy(false);
      // 清空选择，方便再次选择同一批文件
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <>
      <div className="scard-label">插画</div>
      <div className="scard">
        <Row
          title="显示导入的插画"
          description="在侧栏底部、新任务页和背景里展示你自己导入的插画。每张图下面选用途、左上角标浅色或深色，三个位置各自在「用途相同、明暗和当前主题一致」的那组里每天轮换一张"
          checked={settings.enabled}
          onToggle={() => setSettings({ enabled: !settings.enabled })}
        />
        <div className="scrow">
          <div className="scrow-l">
            <b>导入插画</b>
            <small>
              可一次选多张。导入时缩到长边 1600 像素并压缩，按亮度自动标浅色 /
              深色；只保存在这台电脑上，不会上传，也不会打包进应用
              <br />
              浅色、深色两版按相同顺序导入即自动配对，切换主题时显示同一幅画
            </small>
          </div>
          <div className="scrow-r">
            <label className={`btn sec illus-import${busy ? " is-busy" : ""}`}>
              <Icon name="upload" size={13} />
              {busy ? "导入中…" : "选择图片…"}
              <input
                ref={inputRef}
                type="file"
                accept="image/*"
                multiple
                disabled={busy}
                className="illus-file"
                onChange={(event) => void onFiles(event.currentTarget.files)}
              />
            </label>
          </div>
        </div>
        {(items.length > 0 || status) && (
          <div className="illus-manage">
            {status && (
              <p className="illus-status" role="status">
                {status}
              </p>
            )}
            {items.length > 0 && (
              <ul className="illus-grid" aria-label="已导入的插画">
                {items.map((item) => {
                  const url = illustrationUrl(item.id, "thumb");
                  const isToday = todayIds.has(item.id);
                  const tone = ILLUSTRATION_TONES.find(
                    (t) => t.value === item.tone,
                  );
                  const otherTone = ILLUSTRATION_TONES.find(
                    (t) => t.value !== item.tone,
                  );
                  return (
                    <li
                      key={item.id}
                      className={`illus-thumb${isToday ? " today" : ""}`}
                    >
                      <div className="illus-frame" data-tip={item.name}>
                        {url && (
                          <img
                            src={url}
                            alt={item.name}
                            loading="lazy"
                            decoding="async"
                          />
                        )}
                        {isToday && <span className="illus-today">今天</span>}
                        {tone && otherTone && (
                          <button
                            type="button"
                            className={`illus-tone illus-tone-${tone.value}`}
                            aria-label={`${item.name} 的明暗：${tone.label}，点按改成${otherTone.label}`}
                            data-tip={`改成${otherTone.label}`}
                            onClick={() =>
                              void setIllustrationTone(item.id, otherTone.value)
                            }
                          >
                            {tone.label}
                          </button>
                        )}
                        <button
                          type="button"
                          className="illus-del"
                          aria-label={`删除 ${item.name}`}
                          data-tip="删除"
                          onClick={() => void deleteIllustration(item.id)}
                        >
                          <Icon name="x" size={12} />
                        </button>
                      </div>
                      <Segmented
                        label={`${item.name} 的用途`}
                        className="illus-role"
                      >
                        {ILLUSTRATION_ROLES.map((role) => (
                          <button
                            key={role.value}
                            type="button"
                            role="radio"
                            aria-checked={item.role === role.value}
                            className={item.role === role.value ? "on" : ""}
                            onClick={() =>
                              void setIllustrationRole(item.id, role.value)
                            }
                          >
                            {role.label}
                          </button>
                        ))}
                      </Segmented>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
        {loaded && items.length === 0 && !status && (
          <div className="scrow">
            <div className="scrow-l">
              <b>内置默认纸感插画</b>
              <small>
                当前未导入个人图片，背景、侧栏底部、新任务页装裱和空状态正在使用下列内置默认图；导入并指定对应用途后将自动优先显示你的图片。
              </small>
              <div className="illus-defaults" aria-label="内置默认插画预览">
                {[
                  { tag: "背景", name: DEFAULT_BACKGROUND_ART[theme].meta.name, url: DEFAULT_BACKGROUND_ART[theme].url, cutout: false },
                  { tag: "侧栏", name: DEFAULT_SIDEBAR_ART[theme].meta.name, url: DEFAULT_SIDEBAR_ART[theme].url, cutout: false },
                  ...DEFAULT_PRINT_PLATES.map((p) => ({
                    tag: `图版 ${p.meta.plateIndex}`,
                    name: p.meta.name,
                    url: theme === "dark" ? p.darkUrl : p.lightUrl,
                    cutout: true,
                  })),
                ].map((d) => (
                  <div className="illus-default-card" key={d.tag}>
                    <div className={`illus-def-frame${d.cutout ? " is-cutout" : ""}`}>
                      <img src={d.url} alt={d.name} loading="lazy" decoding="async" />
                      <span className="illus-default-tag">{d.tag}</span>
                    </div>
                    <span>{d.name}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        <Row
          title="侧栏底部"
          description="从标为「侧栏」的图里每天选一张（未导入时用默认水墨小品），贴在侧栏底部向上渐隐；不挡会话列表"
          checked={settings.sidebar}
          disabled={off}
          onToggle={() => setSettings({ sidebar: !settings.sidebar })}
        />
        <Row
          title="新任务页装裱"
          description="开始对话之前在输入框旁展示装裱图版，悬停可切换「换一幅」；窗口较窄时自动隐藏"
          checked={settings.home}
          disabled={off}
          onToggle={() => setSettings({ home: !settings.home })}
        />
        <Row
          title="空状态与空白详情"
          description="在收件箱清空、看板/笔记/自动化/审阅为空时显示无边框纯画面插画，关闭后回到静态字形"
          checked={settings.empty}
          disabled={off}
          onToggle={() => setSettings({ empty: !settings.empty })}
        />
        <Row
          title="打乱顺序"
          description="仍然每天一张，但不按导入顺序轮换"
          checked={settings.shuffle}
          disabled={off}
          onToggle={() => setSettings({ shuffle: !settings.shuffle })}
        />
      </div>
    </>
  );
}
