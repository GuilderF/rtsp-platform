export function FavoriteButton({ active = false, compact = false, disabled, onClick }) {
  const label = active ? "Remover dos favoritos" : "Adicionar aos favoritos";

  return (
    <button
      type="button"
      className={`favorite-toggle${active ? " is-active" : ""}${compact ? " favorite-toggle--compact" : ""}`}
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.(event);
      }}
    >
      <span aria-hidden="true">{active ? "★" : "☆"}</span>
    </button>
  );
}
