import { useEffect, useRef, useState } from "react";
import { badge } from "../../shared/desk";
import { t } from "../../shared/i18n";
import type { SessionState } from "../../shared/types";
import { label } from "./SessionFlash";

export function QuickSwitch({ sessions, active, unread, since, select, close }: {
  sessions: SessionState[]; active?: string; unread: Set<string>; since: Map<string,number>;
  select: (id: string) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector("input")?.focus();
    const timer = window.setInterval(() => tick(Date.now()), 15000);
    return () => { window.clearInterval(timer); node.close(); };
  }, []);
  const words = query.toLowerCase().trim().split(/\s+/u);
  const results = sessions.filter(s => {
    const text = [s.title,s.projectName,s.cwd,label(s),badge(s.id),s.identity?.mark].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
  const current = Math.min(index, results.length - 1);
  const highlighted = results[current]?.id;
  useEffect(() => { dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest"}); }, [highlighted]);
  const status = {busy:t("作業中"),waiting:t("入力待ち"),idle:t("待機中"),error:t("異常終了"),exited:t("停止中")};
  return <dialog ref={dialog} className="quick-switch" aria-label={t("作業を切り替え")} onCancel={close}>
    <div><input role="combobox" aria-controls="quick-results" aria-expanded="true"
      aria-activedescendant={highlighted ? "quick-"+highlighted : undefined}
      aria-label={t("作業を切り替え")} placeholder={t("作業名・案件・AIで検索")} value={query}
      onChange={e=>{setQuery(e.target.value);setIndex(0);}}
      onKeyDown={e=>{
        if (e.nativeEvent.isComposing || e.keyCode === 229 || !results.length) return;
        if (e.key==="ArrowDown" || e.key==="ArrowUp") {
          e.preventDefault(); setIndex((current+(e.key==="ArrowDown"?1:-1)+results.length)%results.length);
        } else if (e.key==="Enter" && !e.repeat) { e.preventDefault(); select(results[current].id); }
      }}/><button type="button" onClick={close}>Esc</button></div>
    <section role="listbox" id="quick-results" aria-label={t("作業を切り替え")}>
      {!results.length && <p>{t("該当する作業はありません")}</p>}
      {results.map((s,i)=>{
        const minutes=Math.max(0, Math.floor((now-(since.get(s.id)??now))/60000));
        return <button type="button" key={s.id} id={"quick-"+s.id} role="option" aria-selected={i===current}
          title={s.cwd} onClick={()=>select(s.id)}>
          <strong>{unread.has(s.id) && "● "}{s.title}{active===s.id && " ✓"}</strong>
          <small>{label(s)} · {badge(s.id)} · {status[s.status]} · {minutes<1?"<1":minutes} min</small>
          <span>{s.cwd}</span>
        </button>;
      })}
    </section>
  </dialog>;
}
