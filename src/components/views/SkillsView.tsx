import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Check,
  ChevronDown,
  ClipboardList,
  FileText,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import {
  installSkill,
  listSkillCatalog,
  uninstallSkill,
  type SkillActionResult,
  type SkillCatalog,
  type SkillClient,
  type SkillClientId,
  type SkillInfo,
  type SkillTargetStatus,
} from "../../lib/api";
import { cn } from "../../lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";

/** 能往里添加（或更新）的状态 */
const canAdd = (status: SkillTargetStatus) =>
  status === "not_installed" || status === "outdated";
/** 里面有一份由我们添加的技能，可以移除 */
const canRemove = (status: SkillTargetStatus) =>
  status === "installed" || status === "outdated" || status === "modified";

const STATUS_NOTE: Partial<Record<SkillTargetStatus, string>> = {
  installed: "已添加",
  outdated: "有新版本",
  modified: "你修改过，不会被覆盖",
  conflict: "已有同名技能，不会改动",
};

const SKILL_LOOK: Record<string, { icon: LucideIcon; tile: string }> = {
  "bob-weekly-report": {
    icon: FileText,
    tile: "bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300",
  },
  "bob-meeting-minutes": {
    icon: ClipboardList,
    tile: "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300",
  },
  "bob-code-review": {
    icon: ShieldCheck,
    tile: "bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300",
  },
  "bob-commit-message": {
    icon: GitBranch,
    tile: "bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300",
  },
};
const DEFAULT_LOOK = {
  icon: Sparkles,
  tile: "bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-gray-300",
};

function SkillIcon({ id, size }: { id: string; size: "sm" | "lg" }) {
  const look = SKILL_LOOK[id] ?? DEFAULT_LOOK;
  const Icon = look.icon;
  return (
    <div
      className={cn(
        "flex items-center justify-center flex-shrink-0",
        size === "lg" ? "w-11 h-11 rounded-xl" : "w-9 h-9 rounded-lg",
        look.tile,
      )}
    >
      <Icon size={size === "lg" ? 20 : 17} />
    </div>
  );
}

function reportFailures(results: SkillActionResult[]) {
  for (const item of results.filter((result) => !result.ok)) {
    toast.error(`${item.client_name}：${item.message}`);
  }
}

interface SkillCardProps {
  skill: SkillInfo;
  clients: SkillClient[];
  onOpen: () => void;
}

/** 紧凑卡片：图标 + 标题 + 一行说明 + 标签。选软件放在点开之后。 */
function SkillCard({ skill, clients, onOpen }: SkillCardProps) {
  const added = clients.filter((client) =>
    canRemove(skill.targets[client.id]),
  ).length;
  const addable = clients.some((client) => canAdd(skill.targets[client.id]));
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group text-left rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-white/5 hover:border-slate-300 dark:hover:border-white/20 hover:shadow-[0_2px_12px_rgba(0,0,0,0.04)] px-4 py-3.5 flex flex-col gap-2.5 transition-all cursor-pointer min-w-0"
    >
      <div className="flex items-start gap-3 min-w-0">
        <SkillIcon id={skill.id} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <div className="min-w-0 flex-1 text-[13px] font-semibold text-slate-800 dark:text-gray-100 truncate">
              {skill.title}
            </div>
            <span
              className={cn(
                "h-6 px-2 rounded-md text-[11px] font-semibold flex items-center gap-0.5 flex-shrink-0 transition-colors",
                addable
                  ? "bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-300 group-hover:bg-blue-600 group-hover:text-white"
                  : "text-emerald-600 dark:text-emerald-400",
              )}
            >
              {addable ? <Plus size={12} /> : <Check size={12} />}
              {addable ? "添加" : "已添加"}
            </span>
          </div>
          <div className="mt-1 h-9 text-xs leading-[18px] text-slate-500 dark:text-gray-400 line-clamp-2">
            {skill.summary}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
          {skill.tags.map((tag) => (
            <span
              key={tag}
              className="px-2 py-0.5 rounded-md bg-slate-100/80 dark:bg-white/10 text-[11px] text-slate-500 dark:text-gray-400 whitespace-nowrap"
            >
              {tag}
            </span>
          ))}
        </div>
        {added > 0 && addable && (
          <span className="flex-shrink-0 text-[11px] text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
            已添加 {added}/{clients.length}
          </span>
        )}
      </div>
    </button>
  );
}

interface SkillDialogProps {
  skill: SkillInfo;
  clients: SkillClient[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}

/** 点「添加」之后才选软件：能添加的默认全选，直接确认就是一键添加。 */
function SkillDialog({ skill, clients, onClose, onChanged }: SkillDialogProps) {
  const [excluded, setExcluded] = useState<Set<SkillClientId>>(new Set());
  const [busy, setBusy] = useState<SkillClientId | "add" | null>(null);
  const [showContent, setShowContent] = useState(false);

  const targets = clients.filter(
    (client) => canAdd(skill.targets[client.id]) && !excluded.has(client.id),
  );

  const toggle = (id: SkillClientId) =>
    setExcluded((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const add = async () => {
    setBusy("add");
    try {
      const results = await installSkill(
        skill.id,
        targets.map((client) => client.id),
      );
      const done = results.filter((item) => item.ok);
      reportFailures(results);
      await onChanged();
      if (done.length) {
        toast.success(
          `「${skill.title}」已添加到 ${done.map((item) => item.client_name).join("、")}`,
          {
            description: "在软件里新开一个对话即可使用",
          },
        );
      }
      if (done.length === results.length) onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (client: SkillClient) => {
    setBusy(client.id);
    try {
      const results = await uninstallSkill(skill.id, [client.id]);
      reportFailures(results);
      for (const item of results.filter((result) => result.ok)) {
        toast.success(`已从 ${item.client_name} 移除`, {
          description: item.message === "已移除" ? undefined : item.message,
        });
      }
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && busy === null && onClose()}>
      <DialogContent className="max-w-md gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5 text-[15px]">
            <SkillIcon id={skill.id} size="sm" />
            {skill.title}
          </DialogTitle>
          <DialogDescription>{skill.summary}</DialogDescription>
        </DialogHeader>

        <div>
          <div className="mb-1.5 text-[11px] font-medium text-slate-400 dark:text-gray-500">
            添加到哪些软件
          </div>
          <div className="rounded-xl border border-slate-200/80 dark:border-white/10 divide-y divide-slate-200/70 dark:divide-white/10">
            {clients.map((client) => {
              const status = skill.targets[client.id];
              const addable = canAdd(status);
              const checked = addable && !excluded.has(client.id);
              return (
                <div
                  key={client.id}
                  className="flex items-center gap-2.5 px-3 h-10"
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={client.name}
                    disabled={!addable || busy !== null}
                    onClick={() => toggle(client.id)}
                    className={cn(
                      "w-4 h-4 rounded-[5px] border flex items-center justify-center flex-shrink-0 transition-colors",
                      !addable
                        ? status === "conflict"
                          ? "border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-white/5 cursor-not-allowed"
                          : "border-emerald-500 bg-emerald-500 text-white cursor-default"
                        : checked
                          ? "border-blue-600 bg-blue-600 text-white cursor-pointer"
                          : "border-slate-300 dark:border-white/20 cursor-pointer",
                    )}
                  >
                    {(checked || (!addable && status !== "conflict")) && (
                      <Check size={11} strokeWidth={3} />
                    )}
                  </button>
                  <span className="text-xs font-medium text-slate-700 dark:text-gray-200 flex-1 truncate">
                    {client.name}
                  </span>
                  {STATUS_NOTE[status] && (
                    <span
                      className={cn(
                        "text-[11px] whitespace-nowrap",
                        status === "installed"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400",
                      )}
                    >
                      {STATUS_NOTE[status]}
                    </span>
                  )}
                  {canRemove(status) && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void remove(client)}
                      className="text-[11px] text-slate-400 dark:text-gray-500 hover:text-red-600 dark:hover:text-red-400 cursor-pointer disabled:opacity-60 flex items-center gap-1"
                    >
                      {busy === client.id && (
                        <Loader2 size={11} className="animate-spin" />
                      )}
                      移除
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowContent((open) => !open)}
            className="text-[11px] text-slate-500 dark:text-gray-400 hover:text-slate-700 dark:hover:text-gray-200 flex items-center gap-1 cursor-pointer"
          >
            <ChevronDown
              size={12}
              className={cn(
                "transition-transform",
                showContent && "rotate-180",
              )}
            />
            {showContent ? "收起内容" : "查看技能内容"}
          </button>
          {showContent && (
            <pre className="mt-2 max-h-52 overflow-auto rounded-xl bg-slate-50 dark:bg-black/30 border border-slate-200/70 dark:border-white/10 p-3 text-[11px] leading-relaxed text-slate-600 dark:text-gray-300 whitespace-pre-wrap select-text">
              {skill.content}
            </pre>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={busy !== null}
            className="h-8 px-3.5 rounded-xl bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 text-xs font-semibold text-slate-600 dark:text-gray-300 cursor-pointer disabled:opacity-60"
          >
            关闭
          </button>
          <button
            type="button"
            onClick={() => void add()}
            disabled={!targets.length || busy !== null}
            className="h-8 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-default"
          >
            {busy === "add" ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Plus size={13} />
            )}
            {targets.length
              ? `添加到 ${targets.length} 个软件`
              : "没有可添加的软件"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SkillsView() {
  const [catalog, setCatalog] = useState<SkillCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addingAll, setAddingAll] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCatalog(await listSkillCatalog());
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const clients = useMemo(
    () => catalog?.clients.filter((client) => client.available) ?? [],
    [catalog],
  );
  const missing = catalog?.clients.filter((client) => !client.available) ?? [];
  const pending = useMemo(
    () =>
      (catalog?.skills ?? []).filter((skill) =>
        clients.some((client) => canAdd(skill.targets[client.id])),
      ),
    [catalog, clients],
  );
  const opened = catalog?.skills.find((skill) => skill.id === openId) ?? null;

  const addEverything = async () => {
    setAddingAll(true);
    try {
      const failures: string[] = [];
      let added = 0;
      for (const skill of pending) {
        const targets = clients
          .filter((client) => canAdd(skill.targets[client.id]))
          .map((client) => client.id);
        const results = await installSkill(skill.id, targets);
        added += results.filter((item) => item.ok).length;
        failures.push(
          ...results
            .filter((item) => !item.ok)
            .map(
              (item) => `${skill.title} → ${item.client_name}：${item.message}`,
            ),
        );
      }
      if (added)
        toast.success(`已添加 ${pending.length} 个技能`, {
          description: "在软件里新开一个对话即可使用",
        });
      for (const line of failures) toast.error(line);
      await load();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAddingAll(false);
    }
  };

  return (
    <div className="w-full flex-1 flex flex-col min-h-0">
      <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-200/80 dark:border-white/10 flex-shrink-0 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-semibold text-slate-800 dark:text-gray-200 whitespace-nowrap">
            技能广场
          </span>
          <span className="text-slate-400 dark:text-gray-500 text-xs">/</span>
          <span className="text-xs text-slate-500 dark:text-gray-400 truncate">
            给 AI 软件添加现成的本领，一键生效
          </span>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0 whitespace-nowrap">
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void load();
            }}
            disabled={loading}
            className="h-8 px-3 rounded-xl bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 text-xs font-semibold text-slate-600 dark:text-gray-300 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={13} className={cn(loading && "animate-spin")} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={() => void addEverything()}
            disabled={addingAll || !pending.length}
            title="把所有技能添加到这台电脑上的全部软件"
            className="h-8 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-default"
          >
            {addingAll ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Sparkles size={13} />
            )}
            <span>
              {pending.length ? `全部添加（${pending.length}）` : "已全部添加"}
            </span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto pr-1">
        {error ? (
          <div className="rounded-2xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 p-4 text-xs text-red-700 dark:text-red-300">
            读取技能列表失败：{error}
          </div>
        ) : !catalog ? (
          <div className="h-40 flex items-center justify-center text-xs text-slate-400">
            <Loader2 size={14} className="animate-spin mr-2" />
            正在读取…
          </div>
        ) : !clients.length ? (
          <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-white/5 p-6 text-center text-xs text-slate-500 dark:text-gray-400">
            这台电脑上还没有找到可以添加技能的软件（
            {missing.map((client) => client.name).join("、")}）。
            <br />
            先安装并打开一次其中任意一个，再回到这里。
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3 pb-4">
            {catalog.skills.map((skill) => (
              <SkillCard
                key={skill.id}
                skill={skill}
                clients={clients}
                onOpen={() => setOpenId(skill.id)}
              />
            ))}
          </div>
        )}
      </div>

      {opened && (
        <SkillDialog
          key={opened.id}
          skill={opened}
          clients={clients}
          onClose={() => setOpenId(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}
