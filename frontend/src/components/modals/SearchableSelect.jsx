import { useEffect, useRef, useState } from "react";

function normalizeOption(option) {
  if (option && typeof option === "object") {
    return {
      value: option.value,
      label: String(option.label ?? option.value),
    };
  }

  return { value: option, label: String(option) };
}

export default function SearchableSelect({
  value,
  options = [],
  placeholder,
  searchPlaceholder = "Search...",
  label,
  required = false,
  disabled = false,
  onChange,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const inputRef = useRef(null);

  const normalizedOptions = options.map(normalizeOption);
  const selectedOption = normalizedOptions.find(
    (option) => option.value === value,
  );

  const search = query.trim().toLowerCase();
  const filteredOptions = search
    ? normalizedOptions.filter(
        (option) =>
          option.label.toLowerCase().includes(search) ||
          String(option.value).toLowerCase().includes(search),
      )
    : normalizedOptions;

  useEffect(() => {
    if (!open) return undefined;

    const handleMouseDown = (event) => {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false);
        setQuery("");
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
        setQuery("");
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const handleSelect = (nextValue) => {
    onChange(nextValue);
    close();
    triggerRef.current?.focus();
  };

  return (
    <div className="search-select" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`search-select__trigger${
          selectedOption ? "" : " is-placeholder"
        }`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="search-select__value">
          {selectedOption ? selectedOption.label : placeholder ?? "Select..."}
        </span>
        <i
          className={`bi ${open ? "bi-chevron-up" : "bi-chevron-down"}`}
          aria-hidden="true"
        />
      </button>

      {required && (
        <input
          className="search-select__native"
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => {}}
        />
      )}

      {open && (
        <div className="search-select__menu">
          <div className="form-field__search">
            <i className="bi bi-search" aria-hidden="true" />

            <input
              ref={inputRef}
              type="search"
              value={query}
              placeholder={searchPlaceholder}
              aria-label={`Search ${label ?? ""}`.trim()}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          <div
            className="search-select__options"
            role="listbox"
            aria-label={label}
          >
            {placeholder !== undefined && (
              <button
                type="button"
                role="option"
                aria-selected={!value}
                className={`search-select__option${
                  !value ? " is-selected" : ""
                }`}
                onClick={() => handleSelect("")}
              >
                {placeholder}
              </button>
            )}

            {filteredOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                className={`search-select__option${
                  option.value === value ? " is-selected" : ""
                }`}
                onClick={() => handleSelect(option.value)}
              >
                {option.label}
              </button>
            ))}

            {filteredOptions.length === 0 && (
              <span className="search-select__empty">No matching options.</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
