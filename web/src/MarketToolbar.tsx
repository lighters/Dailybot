import { Icon } from './icons';
import { escapeField } from './modal';
import { SettingsButton } from './SettingsButton';

export type MarketView = 'apps' | 'connected' | 'skills';

type Props = {
  view: MarketView;
  counts: Record<MarketView, number>;
  hasConnected: boolean;
  search: string;
  disabled: boolean;
  onView: (view: MarketView) => void;
  onSearch: (text: string) => void;
};

export function MarketToolbar({ view, counts, hasConnected, search, disabled, onView, onSearch }: Props) {
  const filter = (id: MarketView, label: string) => (
    <SettingsButton
      aria-pressed={id === view}
      disabled={disabled}
      onClick={() => onView(id)}
    >{label}<span>{counts[id]}</span></SettingsButton>
  );
  return (
    <div className="market-toolbar">
      <div role="group" aria-label="插件市场分类" className="market-filters">
        {filter('apps', '应用插件')}
        {(hasConnected || view === 'connected') && filter('connected', '已连接')}
        {filter('skills', '技能模板')}
      </div>
      <div className="market-search">
        <Icon name="search"/>
        <input
          aria-label="搜索应用或技能"
          placeholder="搜索应用或技能"
          value={search}
          disabled={disabled}
          onChange={e => onSearch(e.target.value)}
          onKeyDown={event => {
            if (search) escapeField(event, () => onSearch(''));
          }}
        />
        {search && <SettingsButton
          aria-label="清空搜索"
          disabled={disabled}
          onClick={event => {
            event.currentTarget.parentElement?.querySelector('input')?.focus();
            onSearch('');
          }}
        ><Icon name="close"/></SettingsButton>}
      </div>
    </div>
  );
}
