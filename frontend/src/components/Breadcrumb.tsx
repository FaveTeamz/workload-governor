import { Link } from "react-router-dom";
import "./Breadcrumb.css";

export interface BreadcrumbItem {
  label: string;
  path?: string; // undefined for current page (not clickable)
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
}

function truncate(text: string, maxLength = 40): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}…`;
}

export function Breadcrumb({ items }: BreadcrumbProps) {
  if (items.length === 0) return null;

  // Generate schema.org BreadcrumbList structured data
  const schemaData = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": items.map((item, index) => ({
      "@type": "ListItem",
      "position": index + 1,
      "name": item.label,
      ...(item.path && { "item": `${window.location.origin}${item.path}` }),
    })),
  };

  const useOverflowMenu = items.length > 3;
  const visibleItems = useOverflowMenu ? [items[0], items[items.length - 1]] : items;

  function renderItem(item: BreadcrumbItem, index: number, isLast: boolean) {
    const needsTruncation = item.label.length > 40;
    const truncatedLabel = truncate(item.label);
    return (
      <li key={`${index}-${item.label}`} className={`breadcrumb__item${!useOverflowMenu && !isLast && index === visibleItems.length - 2 ? " breadcrumb__item--parent" : ""}${isLast ? " breadcrumb__item--current" : ""}`}>
        {isLast ? (
          <span className="breadcrumb__text" aria-current="page" title={needsTruncation ? item.label : undefined}>{truncatedLabel}</span>
        ) : (
          <>
            <Link to={item.path!} className="breadcrumb__link" title={needsTruncation ? item.label : undefined}>{truncatedLabel}</Link>
            <span className="breadcrumb__separator" aria-hidden="true">/</span>
          </>
        )}
      </li>
    );
  }

  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      <script type="application/ld+json">
        {JSON.stringify(schemaData)}
      </script>
      <ol className="breadcrumb__list">
        {useOverflowMenu ? (
          <>
            {renderItem(items[0], 0, false)}
            <li className="breadcrumb__item breadcrumb__overflow">
              <details>
                <summary aria-label={`Show ${items.length - 2} earlier pages`}>… <span className="breadcrumb__overflow-count">{items.length - 2} earlier</span></summary>
                <ol className="breadcrumb__overflow-menu" aria-label="Earlier breadcrumb pages">
                  {items.slice(1, -1).map((item, index) => <li key={`${index}-${item.label}`}>
                    {item.path ? <Link to={item.path}>{item.label}</Link> : <span>{item.label}</span>}
                  </li>)}
                </ol>
              </details>
              <span className="breadcrumb__separator" aria-hidden="true">/</span>
            </li>
            {renderItem(items[items.length - 1], 1, true)}
          </>
        ) : items.map((item, index) => renderItem(item, index, index === items.length - 1))}
      </ol>
    </nav>
  );
}
