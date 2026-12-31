"use client";

import { type ChangeEvent, type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";

type FormStatus = "idle" | "loading" | "success" | "duplicate" | "error";

type LeadFields = {
  name: string;
  email: string;
  phone: string;
  company: string;
};

const EMPTY: LeadFields = { name: "", email: "", phone: "", company: "" };

function leadError(status: number, error?: string): string {
  if (status === 429 || error === "Too many requests") {
    return "Слишком много заявок с этого адреса. Подождите минуту и отправьте снова.";
  }
  if (status === 400 || error === "Invalid email") {
    return "Укажите почту в виде имя@домен.ru.";
  }
  if (status === 500) {
    return "Заявку не удалось записать. Повторите отправку.";
  }
  return "Заявку не удалось отправить. Повторите отправку.";
}

export function LeadForm() {
  const [fields, setFields] = useState<LeadFields>(EMPTY);
  const [status, setStatus] = useState<FormStatus>("idle");
  const [message, setMessage] = useState("");
  const resultRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (status === "success" || status === "duplicate") resultRef.current?.focus();
  }, [status]);

  const setField = (key: keyof LeadFields) => (event: ChangeEvent<HTMLInputElement>) => {
    setFields((prev) => ({ ...prev, [key]: event.target.value }));
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("loading");
    setMessage("");
    try {
      const response = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, source: "cta" }),
      });
      let data: { error?: string; duplicate?: boolean } = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }
      if (response.status === 201) {
        setStatus("success");
        return;
      }
      if (response.ok && data.duplicate) {
        setStatus("duplicate");
        return;
      }
      setMessage(leadError(response.status, data.error));
      setStatus("error");
    } catch {
      setMessage("Нет соединения. Повторите отправку.");
      setStatus("error");
    }
  }

  const done = status === "success" || status === "duplicate";

  return (
    <section className="ticket" id="zayavka" aria-labelledby="ticket-heading">
      <div className="sheet ticket-grid">
        <div className="ticket-copy">
          <h2 id="ticket-heading">Какой склад ведёте</h2>
          <p className="lede">
            Напишите почту. Имя, телефон и компания помогают понять, с кем говорим. Ответим на эту почту.
          </p>
        </div>

        <div className="ticket-card" data-reveal="" style={{ "--i": 1 } as CSSProperties}>
        {done ? (
          <div className="ticket-result" role="status">
            <h3 ref={resultRef} tabIndex={-1}>
              {status === "duplicate" ? "Эта почта уже записана" : "Заявка принята"}
            </h3>
            <p>
              {status === "duplicate"
                ? `Повторно отправлять не нужно. Ответим на ${fields.email.trim()}.`
                : `Ответим на ${fields.email.trim()}.`}
            </p>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setStatus("idle");
                setMessage("");
              }}
            >
              Новая заявка
            </button>
          </div>
        ) : (
          <form className="lead-form" onSubmit={onSubmit} aria-busy={status === "loading"} noValidate={false}>
            <div className="field">
              <label htmlFor="lead-name">Имя</label>
              <input
                id="lead-name"
                name="name"
                type="text"
                autoComplete="name"
                value={fields.name}
                onChange={setField("name")}
                placeholder="Анна Котова"
              />
            </div>
            <div className="field">
              <label htmlFor="lead-email">Почта, обязательно</label>
              <input
                id="lead-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                inputMode="email"
                spellCheck={false}
                aria-invalid={status === "error"}
                aria-describedby={status === "error" ? "lead-error" : undefined}
                value={fields.email}
                onChange={setField("email")}
                placeholder="anna@terminal.ru"
              />
            </div>
            <div className="field">
              <label htmlFor="lead-phone">Телефон</label>
              <input
                id="lead-phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                value={fields.phone}
                onChange={setField("phone")}
                placeholder="+7 900 000-00-00"
              />
            </div>
            <div className="field">
              <label htmlFor="lead-company">Компания или склад</label>
              <input
                id="lead-company"
                name="company"
                type="text"
                autoComplete="organization"
                value={fields.company}
                onChange={setField("company")}
                placeholder="Северный терминал"
              />
            </div>
            {status === "error" ? (
              <p className="form-error" id="lead-error" role="alert">
                {message}
              </p>
            ) : null}
            <button className="stamp" type="submit" disabled={status === "loading"}>
              {status === "loading" ? "Отправляем заявку" : "Отправить заявку"}
            </button>
          </form>
        )}
        </div>
      </div>
    </section>
  );
}
