import { useEffect, useState, type ReactNode } from "react";
import { BadgeCheck, ExternalLink, Grid2X2 } from "lucide-react";
import { CatalogSearch, CatalogSegments } from "../components/CatalogControls";
import { Button, Empty, ErrorState, Loading, Modal } from "../components/ui";
import { useApi } from "../core/hooks";
import { query, type AppInfo, type Skill } from "../core/types";
import type { CatalogAction } from "./McpCatalog";

const catalogs = [
  { value: "research", label: "科研技能" },
  { value: "skillhub", label: "SkillHub" },
  { value: "skills_sh", label: "skills.sh" },
] as const;
type Provider = (typeof catalogs)[number]["value"];
interface DiscoverySkill extends AppInfo {
  id: string;
  skill_id: string;
  provider: Provider;
  source: string;
  url?: string;
  version?: string;
  verified?: boolean;
}

export function SkillDiscovery({
  installedSkills,
  ready,
  busy,
  run,
  renderIdentity,
}: {
  installedSkills: Skill[];
  ready: boolean;
  busy: boolean;
  run: CatalogAction;
  renderIdentity: (skill: DiscoverySkill) => ReactNode;
}) {
  const [provider, setProvider] = useState<Provider>("research");
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<DiscoverySkill | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const term = input.trim();
  const local = provider === "research";
  const searching = !local && term.length >= 2;
  const waitingForSearch = searching && term !== search;
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(term), 300);
    return () => window.clearTimeout(timer);
  }, [term]);

  const path = searching
    ? "search?" + query({ provider, q: search })
    : "trending?" + query({ provider });
  const result = useApi<{
    skills: DiscoverySkill[];
    install_supported?: boolean;
  }>(waitingForSearch ? null : "/api/webui/skills/" + path);
  const skills = (result.data?.skills ?? []).filter(
    (skill) =>
      skill.provider === provider &&
      (!local ||
        [skill.name, skill.skill_id, skill.description].some((value) =>
          value?.toLowerCase().includes(term.toLowerCase()),
        )),
  );
  const installedNames = new Set(installedSkills.map((skill) => skill.name));
  const loading = ready && (waitingForSearch || result.isLoading);
  const hasSingleLetter = !local && term.length === 1;

  async function install(skill: DiscoverySkill) {
    setInstallingId(skill.id);
    try {
      const result = await run("skill.install", {
        provider: skill.provider,
        source: skill.source,
        skill: skill.skill_id,
        ...(skill.version ? { version: skill.version } : {}),
      });
      if (result) setSelected(null);
    } finally {
      setInstallingId(null);
    }
  }

  return (
    <section className="catalog-discovery" aria-label="发现技能">
      <CatalogSegments
        label="技能目录来源"
        options={catalogs}
        value={provider}
        onChange={setProvider}
      />
      <CatalogSearch
        label="搜索可安装技能"
        value={input}
        onChange={(value) => setInput(value.slice(0, 100))}
      />
      {hasSingleLetter && (
        <p className="catalog-discovery-hint">输入至少两个字符即可搜索。</p>
      )}
      {loading && (
        <Loading label={searching ? "正在搜索技能" : "正在加载技能目录"} />
      )}
      {result.error && (
        <ErrorState error={result.error} retry={() => void result.refetch()} />
      )}
      {skills.length > 0 && (
        <div
          className="catalog-panel catalog-discover"
          aria-label={local ? "科研技能" : searching ? "搜索结果" : "热门技能"}
        >
          {skills.map((skill) => {
            const installed =
              skill.installed || installedNames.has(skill.skill_id);
            const installSupported =
              result.data?.install_supported !== false &&
              skill.install_supported !== false;
            return (
              <article className="catalog-tool-row" key={skill.id}>
                <span className="catalog-tool-identity">
                  {renderIdentity(skill)}
                </span>
                {!local && skill.verified && (
                  <span className="catalog-verified" title="已认证发布者">
                    <BadgeCheck size={16} aria-label="已认证发布者" />
                  </span>
                )}
                {!local && skill.url && /^https:\/\//i.test(skill.url) && (
                  <a
                    className="catalog-source-link"
                    href={skill.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={skill.name + " 的来源页面"}
                  >
                    <ExternalLink size={15} aria-hidden />
                  </a>
                )}
                <Button
                  disabled={!ready || busy || installed || !installSupported}
                  busy={installingId === skill.id}
                  aria-label={installed ? undefined : "安装 " + skill.name}
                  onClick={() =>
                    local ? void install(skill) : setSelected(skill)
                  }
                >
                  {installed
                    ? "已安装"
                    : installSupported
                      ? "安装"
                      : "暂不可安装"}
                </Button>
              </article>
            );
          })}
        </div>
      )}
      {!loading && !result.error && !skills.length && (
        <Empty
          icon={Grid2X2}
          title={
            !ready
              ? "等待连接本机服务"
              : term && !hasSingleLetter
                ? "没有匹配的技能"
                : "暂无可发现的技能"
          }
        />
      )}
      <Modal
        open={!!selected}
        onOpenChange={(open) => {
          if (!open && !installingId) setSelected(null);
        }}
        title={selected ? "安装 " + selected.name : "安装技能"}
        description="这是第三方技能。安装后可在「已安装」里查看说明、停用或移除。"
      >
        {selected && (
          <>
            <p className="catalog-discovery-hint">
              {
                catalogs.find((catalog) => catalog.value === selected.provider)
                  ?.label
              }{" "}
              · {selected.source}
              {selected.version && " · " + selected.version}
            </p>
            <div className="modal-footer">
              <Button
                disabled={!!installingId}
                onClick={() => setSelected(null)}
              >
                取消
              </Button>
              <Button
                variant="primary"
                busy={!!installingId}
                disabled={busy || !ready}
                onClick={() => void install(selected)}
              >
                确认安装
              </Button>
            </div>
          </>
        )}
      </Modal>
    </section>
  );
}
