'use client';

/* eslint-disable @next/next/no-img-element */
import React, { useEffect, useRef, useState } from 'react';
import './ecosystem.css';

type BrandId = 'cloud' | 'dad' | 'moviva' | 'famba';
type JoinType = 'family' | 'individual' | 'company';

interface BrandInfo {
  kicker: string;
  title: string;
  copy: string;
  items: string[];
  href: string;
  nodeClass: string;
  logo: string;
  logoWidth: number;
  logoHeight: number;
  logoTall?: boolean;
  subtitle: string;
  domainLabel: string;
  ariaLabel: string;
}

const BRAND_ORDER: BrandId[] = ['cloud', 'dad', 'moviva', 'famba'];

const BRAND_INFO: Record<BrandId, BrandInfo> = {
  cloud: {
    kicker: 'Maternal & infant wellness',
    title: 'Cloud Baby',
    copy: 'Support for the journey into parenthood and the everyday needs of growing families — bringing maternal and infant wellness together with practical family finance tools.',
    items: [
      'Pregnancy and new-parent support',
      'Baby wellness, essentials and care',
      'Family finance and gifting tools',
    ],
    href: 'https://www.cloudbaby.co',
    nodeClass: 'n-cloud',
    logo: '/logos/cloudbaby.png',
    logoWidth: 360,
    logoHeight: 93,
    subtitle: 'Mother & infant wellness',
    domainLabel: 'cloudbaby.co ↗',
    ariaLabel: 'Cloud Baby, mother and infant wellness (opens in a new tab)',
  },
  dad: {
    kicker: 'Fatherhood & workplace wellbeing',
    title: 'Everyday Dad',
    copy: 'A modern fatherhood platform connecting men through useful content, conversations, community and programmes that help workplaces better support fathers.',
    items: [
      'Fatherhood content and podcast',
      'Community and practical resources',
      'Workplace fatherhood programmes',
    ],
    href: 'https://www.everydaydad.club',
    nodeClass: 'n-dad',
    logo: '/logos/everydaydad.png',
    logoWidth: 302,
    logoHeight: 200,
    logoTall: true,
    subtitle: 'Fatherhood & workplace',
    domainLabel: 'everydaydad.club ↗',
    ariaLabel: 'Everyday Dad, fatherhood and workplace (opens in a new tab)',
  },
  moviva: {
    kicker: 'Chronic condition & everyday wellness',
    title: 'Moviva',
    copy: 'A family wellness experience supporting people and households navigating chronic conditions while making space for everyday wellbeing.',
    items: [
      'Support around hypertension and diabetes',
      'Family support for cancer and chronic conditions',
      'Everyday family wellness',
    ],
    href: 'https://www.moviva.co.zw',
    nodeClass: 'n-movi',
    logo: '/logos/moviva.png',
    logoWidth: 360,
    logoHeight: 96,
    subtitle: 'Chronic & everyday wellness',
    domainLabel: 'moviva.co.zw ↗',
    ariaLabel: 'Moviva, chronic and everyday wellness (opens in a new tab)',
  },
  famba: {
    kicker: 'Everyday mobility',
    title: 'Famba',
    copy: 'Practical mobility tools designed to make everyday movement, transport and related services easier to navigate.',
    items: [
      'Everyday mobility tools',
      'Connected transport and travel services',
      'Mobility-related services and support',
    ],
    href: 'https://www.famba.co.zw',
    nodeClass: 'n-famba',
    logo: '/logos/famba.png',
    logoWidth: 360,
    logoHeight: 136,
    subtitle: 'Everyday mobility',
    domainLabel: 'famba.co.zw ↗',
    ariaLabel: 'Famba, everyday mobility (opens in a new tab)',
  },
};

export default function EcosystemPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [activeBrand, setActiveBrand] = useState<BrandId>('cloud');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<JoinType>('family');
  const [joinType, setJoinType] = useState<JoinType>('family');
  const [joinName, setJoinName] = useState('');
  const [joinEmail, setJoinEmail] = useState('');
  const [joinToast, setJoinToast] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const reveals = root.querySelectorAll<HTMLElement>('.reveal');
    if (typeof IntersectionObserver === 'undefined') {
      reveals.forEach((el) => el.classList.add('visible'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );

    reveals.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const openJoin = (type: JoinType) => {
    setModalMode(type);
    setJoinType(type);
    setJoinToast(false);
    setModalOpen(true);
  };

  const closeJoin = () => {
    setModalOpen(false);
  };

  const submitJoin = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setJoinToast(true);
  };

  const currentBrand = BRAND_INFO[activeBrand];
  const modalTitle =
    modalMode === 'company'
      ? 'Join as a company'
      : modalMode === 'individual'
        ? 'Join as an individual'
        : 'Join as a family';
  const modalCopy =
    modalMode === 'company'
      ? 'Explore corporate membership and a more connected way to support employees and their families.'
      : 'Register your interest in the ParentaNova family ecosystem.';

  return (
    <div className="pn-root" ref={rootRef}>
      <header className="topbar">
        <div className="wrap nav">
          <a className="brand" href="#home" aria-label="ParentaNova home">
            <img
              className="brand-logo"
              src="/logos/parentanova-wordmark.png"
              alt="ParentaNova"
              width={640}
              height={90}
            />
          </a>
          <nav className={`navlinks${navOpen ? ' open' : ''}`} id="navlinks">
            <a href="#ecosystem" onClick={() => setNavOpen(false)}>
              Our ecosystem
            </a>
            <a href="#membership" onClick={() => setNavOpen(false)}>
              Membership
            </a>
            <a href="#about" onClick={() => setNavOpen(false)}>
              Our vision
            </a>
          </nav>
          <div className="nav-actions">
            <button
              type="button"
              className="btn btn-dark btn-small"
              onClick={() => openJoin('family')}
            >
              Join ParentaNova
            </button>
            <button
              type="button"
              className="menu"
              aria-label="Open menu"
              aria-expanded={navOpen}
              onClick={() => setNavOpen((prev) => !prev)}
            >
              ☰
            </button>
          </div>
        </div>
      </header>

      <main>
        <section className="hero" id="home">
          <div className="wrap hero-grid">
            <div className="hero-copy">
              <div className="eyebrow">A global family wellness company</div>
              <h1 className="serif">
                Everyday life,
                <br />
                <em>connected.</em>
              </h1>
              <p className="lead">
                One connected ecosystem for everyday life for an everyday family.
              </p>
              <p className="lead" style={{ fontSize: '14px', color: '#b7c1ce' }}>
                The tools, support and services that help families navigate life —
                brought together in one place.
              </p>
              <div className="hero-buttons">
                <button
                  type="button"
                  className="btn btn-gold"
                  onClick={() => openJoin('family')}
                >
                  Join as a family <span>↗</span>
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => openJoin('company')}
                >
                  Join as a company <span>↗</span>
                </button>
              </div>
              <div className="hero-note">
                Built around real family life. Designed to grow with every generation.
              </div>
            </div>
            <div className="hero-photo">
              <img
                src="https://images.unsplash.com/photo-1511895426328-dc8714191300?auto=format&fit=crop&w=1100&q=85"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.style.background = '#203552';
                }}
                alt="A multigenerational family spending time together"
              />
              <div className="photo-tag">
                <strong>Life happens together.</strong>One family. Many needs. A
                connected way forward.
              </div>
            </div>
          </div>
        </section>

        <section className="quick-path">
          <div className="wrap quick-grid">
            <a
              className="quick-link"
              href="https://www.cloudbaby.co"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className="quick-icon">♡</span>
              <span>
                <small>
                  For mothers &amp; families
                  <span className="qp-brand"> · Cloud Baby</span>
                </small>
                <strong>
                  I&apos;m a Mom <span style={{ color: '#b18c4c' }}>↗</span>
                </strong>
              </span>
            </a>
            <div className="quick-divider" />
            <a
              className="quick-link"
              href="https://www.everydaydad.club"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className="quick-icon">✳</span>
              <span>
                <small>
                  For fathers &amp; men
                  <span className="qp-brand"> · Everyday Dad</span>
                </small>
                <strong>
                  I&apos;m a Dad <span style={{ color: '#b18c4c' }}>↗</span>
                </strong>
              </span>
            </a>
          </div>
        </section>

        <section className="section ecosystem" id="ecosystem">
          <div className="wrap">
            <div className="section-head reveal">
              <div className="eyebrow">The ParentaNova ecosystem</div>
              <h2 className="serif">
                A connected world,
                <br />
                with family at the centre.
              </h2>
              <p>
                Every family is different. Our ecosystem brings together focused
                brands and everyday services around the people who matter most.
              </p>
            </div>
            <div className="eco-layout">
              <div className="eco-visual reveal" aria-label="Interactive ecosystem map">
                <div className="orbit two" />
                <div className="orbit one" />
                <div className="family-core">
                  <div>
                    <span>Family</span>
                    <br />
                    <small>At the centre</small>
                  </div>
                </div>
                {BRAND_ORDER.map((id) => {
                  const brand = BRAND_INFO[id];
                  const isActive = activeBrand === id;
                  return (
                    <a
                      key={id}
                      id={id === 'cloud' || id === 'dad' ? id : undefined}
                      className={`node ${brand.nodeClass}${isActive ? ' active' : ''}`}
                      data-brand={id}
                      href={brand.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={brand.ariaLabel}
                      onMouseEnter={() => setActiveBrand(id)}
                      onFocus={() => setActiveBrand(id)}
                      onClick={() => setActiveBrand(id)}
                    >
                      <img
                        className={`node-logo${brand.logoTall ? ' tall' : ''}`}
                        src={brand.logo}
                        alt=""
                        width={brand.logoWidth}
                        height={brand.logoHeight}
                      />
                      <small>{brand.subtitle}</small>
                      <span className="visit">{brand.domainLabel}</span>
                    </a>
                  );
                })}
              </div>
              <div className="eco-detail reveal" aria-live="polite">
                <div className="detail-kicker" id="detail-kicker">
                  {currentBrand.kicker}
                </div>
                <h3 id="detail-title">{currentBrand.title}</h3>
                <p id="detail-copy">{currentBrand.copy}</p>
                <ul className="detail-list" id="detail-list">
                  {currentBrand.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <div className="detail-actions">
                  <a
                    className="btn btn-dark btn-small"
                    id="detail-visit"
                    href={currentBrand.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Visit {currentBrand.title} ↗
                  </a>
                  <a className="btn btn-light btn-small" href="#membership">
                    Explore membership
                  </a>
                </div>
                <p className="eco-hint">
                  Hover over a brand to learn more, or click to visit its website.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="section membership" id="membership">
          <div className="wrap">
            <div className="section-head center reveal">
              <div className="eyebrow" style={{ color: 'var(--gold2)' }}>
                One ecosystem. Different ways to belong.
              </div>
              <h2 className="serif">
                For every kind of family.
                <br />
                And the organisations around them.
              </h2>
              <p>
                Membership is being designed for individuals, whole families and
                companies that want to support the wellbeing of their people.
              </p>
            </div>
            <div className="member-grid">
              <article className="member-type reveal">
                <h3>Individual</h3>
                <p>
                  Discover relevant content, tools and services for your own everyday
                  life.
                </p>
                <button
                  type="button"
                  className="btn btn-gold"
                  onClick={() => openJoin('individual')}
                >
                  Join as an individual ↗
                </button>
              </article>
              <article className="member-type reveal">
                <h3>Family</h3>
                <p>
                  Bring the needs of your household into one connected family
                  experience.
                </p>
                <button
                  type="button"
                  className="btn btn-gold"
                  onClick={() => openJoin('family')}
                >
                  Join as a family ↗
                </button>
              </article>
              <article className="member-type reveal">
                <h3>Corporate</h3>
                <p>
                  Enrol employees and their families in a privacy-conscious family
                  wellness ecosystem.
                </p>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => openJoin('company')}
                >
                  Partner with us ↗
                </button>
              </article>
            </div>
            <div className="privacy reveal" id="privacy">
              <div className="shield">◈</div>
              <p>
                <strong>Family privacy comes first.</strong> Corporate membership is
                designed to let companies enrol employees and their families without
                giving employers access to private family profiles, personal activity
                or individual family data. Every service is subject to clear consent,
                privacy controls and applicable data-protection requirements.
              </p>
            </div>
            <p className="center demo-note">
              Membership registration shown here is a demonstration. No account is
              created and no information is submitted to a server.
            </p>
          </div>
        </section>

        <section className="final-cta" id="join">
          <div className="wrap reveal">
            <div className="eyebrow">The next chapter of everyday life</div>
            <h2 className="serif">
              Let&apos;s make family life
              <br />
              feel more connected.
            </h2>
            <p>
              Be part of the ParentaNova journey as an individual, a family or an
              organisation that believes families deserve better support.
            </p>
            <button
              type="button"
              className="btn btn-dark"
              onClick={() => openJoin('family')}
            >
              Join the ecosystem ↗
            </button>{' '}
            <button
              type="button"
              className="btn btn-light"
              onClick={() => openJoin('company')}
            >
              For companies ↗
            </button>
          </div>
        </section>
      </main>

      <footer className="footer" id="about">
        <div className="wrap">
          <div className="footer-grid">
            <div>
              <a className="brand" href="#home" aria-label="ParentaNova home">
                <img
                  className="brand-logo"
                  src="/logos/parentanova-wordmark-light.png"
                  alt="ParentaNova"
                  width={640}
                  height={90}
                />
              </a>
              <p>
                A global family wellness company building one connected ecosystem for
                everyday life for an everyday family.
              </p>
            </div>
            <div>
              <h4>Our ecosystem</h4>
              <a
                href="https://www.cloudbaby.co"
                target="_blank"
                rel="noopener noreferrer"
              >
                Cloud Baby ↗
              </a>
              <a
                href="https://www.everydaydad.club"
                target="_blank"
                rel="noopener noreferrer"
              >
                Everyday Dad ↗
              </a>
              <a
                href="https://www.moviva.co.zw"
                target="_blank"
                rel="noopener noreferrer"
              >
                Moviva ↗
              </a>
              <a
                href="https://www.famba.co.zw"
                target="_blank"
                rel="noopener noreferrer"
              >
                Famba ↗
              </a>
            </div>
            <div>
              <h4>Discover</h4>
              <a href="#ecosystem">Our ecosystem</a>
              <a href="#membership">Membership</a>
              <a href="#privacy">Family privacy</a>
              <a href="#join">Join ParentaNova</a>
            </div>
            <div>
              <h4>Connect</h4>
              <a href="mailto:hello@parentanova.com">Contact ParentaNova</a>
              <a href="#membership">Partner with us</a>
              <a href="#privacy">Privacy</a>
              <a href="#terms">Terms</a>
            </div>
          </div>
          <div
            id="terms"
            style={{ fontSize: '10px', color: '#8996a8', marginTop: '22px' }}
          >
            Website prototype terms: demonstrations are illustrative only and do not
            create accounts or submit information. Membership benefits and
            participating services will be defined before launch.
          </div>
          <div className="copyright">
            <span>
              © <span id="year" suppressHydrationWarning>{new Date().getFullYear()}</span> ParentaNova. All rights reserved.
            </span>
            <span>Designed around everyday family life.</span>
          </div>
        </div>
      </footer>

      <div
        className={`modal${modalOpen ? ' open' : ''}`}
        id="joinModal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modalTitle"
        onClick={(e) => {
          if (e.target === e.currentTarget) closeJoin();
        }}
      >
        <div className="modal-box">
          <button
            type="button"
            className="modal-close"
            aria-label="Close"
            onClick={closeJoin}
          >
            ×
          </button>
          <div className="eyebrow">ParentaNova membership</div>
          <h3 id="modalTitle">{modalTitle}</h3>
          <p id="modalCopy">{modalCopy}</p>
          <form onSubmit={submitJoin}>
            <label htmlFor="joinType">I am joining as</label>
            <select
              id="joinType"
              value={joinType}
              onChange={(e) => setJoinType(e.target.value as JoinType)}
            >
              <option value="family">A family</option>
              <option value="individual">An individual</option>
              <option value="company">A company</option>
            </select>
            <label htmlFor="joinName">Name</label>
            <input
              id="joinName"
              required
              value={joinName}
              onChange={(e) => setJoinName(e.target.value)}
              placeholder="Your name or organisation"
            />
            <label htmlFor="joinEmail">Email address</label>
            <input
              id="joinEmail"
              type="email"
              required
              value={joinEmail}
              onChange={(e) => setJoinEmail(e.target.value)}
              placeholder="you@example.com"
            />
            <button className="btn btn-dark" type="submit">
              Preview sign-up
            </button>
          </form>
          <div className={`toast${joinToast ? ' show' : ''}`} id="joinToast">
            Demo complete. No details have been sent or stored.
          </div>
        </div>
      </div>
    </div>
  );
}
