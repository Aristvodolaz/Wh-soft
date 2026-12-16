import type { CSSProperties } from "react";
import { Aisle } from "../components/aisle";
import { LeadForm } from "../components/lead-form";
import { CountUp, Motion } from "../components/motion";
import { CONTACT_EMAIL, CONTACT_PHONE, CONTACT_PHONE_TEL, H1 } from "../lib/site";

const STEPS = [
  {
    title: "Приёмка",
    text: "Слева, у ворот. Пока паллета у ворот, адресный остаток не меняется.",
  },
  {
    title: "Хранение",
    text: "Стеллажи по центру. Каждая ячейка имеет адрес, например A-14.",
  },
  {
    title: "Отбор",
    text: "В проходе. Маршрут отбора строится по адресам ячеек.",
  },
  {
    title: "Отгрузка",
    text: "Справа. В перемещении видно, откуда сняли и куда поставили.",
  },
];

const POINTS = [
  "Адрес ячейки в каждой строке остатка",
  "Приёмка и отгрузка видны в одной цепочке",
  "Отбор строится по адресам ячеек",
];

// Staggered reveal: data-reveal marks the element, --i sets its delay index.
const reveal = (i = 0) => ({
  "data-reveal": "",
  style: { "--i": i } as CSSProperties,
});

export default function Page() {
  return (
    <>
      <Motion />
      <a className="skip" href="#content">
        К содержанию
      </a>
      <header className="mast">
        <div className="sheet mast-row">
          <a className="brand" href="/">
            <img src="/mark.svg" alt="" width="32" height="32" />
            <span>Инвентум</span>
          </a>
          <nav className="mast-nav" aria-label="Разделы страницы">
            <a href="#prohod">Проход</a>
            <a href="#fakty">Цифры</a>
            <a className="action action-sm" href="#zayavka">
              Оставить заявку
            </a>
          </nav>
        </div>
      </header>

      <main id="content">
        <section className="hero" aria-labelledby="hero-title">
          <div className="sheet hero-grid">
            <div>
              <p className="eyebrow" {...reveal(0)}>
                Склад по адресу ячейки
              </p>
              <h1 id="hero-title" {...reveal(1)}>
                {H1}
              </h1>
              <p className="sub" {...reveal(2)}>
                В остатке записаны номенклатура, количество и адрес ячейки.
              </p>
              <div className="hero-actions" {...reveal(3)}>
                <a className="action" href="#zayavka">
                  Оставить заявку
                </a>
                <a className="text-link" href="#prohod">
                  Как устроен проход
                </a>
              </div>
              <ul className="hero-points" {...reveal(4)}>
                {POINTS.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </div>
            <figure className="figure-card" {...reveal(2)}>
              <Aisle />
              <figcaption>Схема одного прохода: приёмка, хранение, отбор и отгрузка.</figcaption>
            </figure>
          </div>
        </section>

        <section className="plan" id="prohod" aria-labelledby="plan-title">
          <div className="sheet">
            <p className="eyebrow" {...reveal(0)}>
              Маршрут
            </p>
            <h2 id="plan-title" {...reveal(0)}>
              Проход
            </h2>
            <p className="sub" {...reveal(1)}>
              Приёмка слева, хранение в стеллажах, отбор в проходе, отгрузка справа.
            </p>
            <ol className="steps">
              {STEPS.map((step, i) => (
                <li key={step.title} {...reveal(i)}>
                  <h3>{step.title}</h3>
                  <p>
                    {step.text.split("A-14").flatMap((part, j) =>
                      j === 0 ? [part] : [<span key={j} className="nowrap">A-14</span>, part],
                    )}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="facts" id="fakty" aria-labelledby="facts-title">
          <div className="sheet">
            <p className="eyebrow" {...reveal(0)}>
              Цифры
            </p>
            <h2 id="facts-title" {...reveal(0)}>
              Три числа одной записи
            </h2>
            <ol>
              <li {...reveal(0)}>
                <p className="num">
                  <CountUp to={48} />
                </p>
                <p>рулонов PL-2040 стоят в ячейке A-14. Это строка остатка, не куча по всему складу.</p>
              </li>
              <li {...reveal(1)}>
                <p className="num">
                  <CountUp to={1048} />
                </p>
                <p>номер прихода. Пока паллета у ворот, адресный остаток не меняется.</p>
              </li>
              <li {...reveal(2)}>
                <p className="num">
                  <CountUp to={2} />
                </p>
                <p>адреса в перемещении: откуда сняли и куда поставили.</p>
              </li>
            </ol>
            <p className="note" {...reveal(3)}>
              Пример одной смены, не сводка по клиентам.
            </p>
          </div>
        </section>

        <LeadForm />
      </main>

      <footer className="colophon">
        <div className="sheet colophon-row">
          <p>Инвентум, 2026. Учёт склада по адресу ячейки.</p>
          <p>
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
            <a href={`tel:${CONTACT_PHONE_TEL}`}>{CONTACT_PHONE}</a>
          </p>
        </div>
      </footer>
    </>
  );
}
