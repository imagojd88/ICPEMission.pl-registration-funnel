/**
 * Nazwy sekcji na stronie tłumacza (`/tlumaczenia/<klucz>`) w języku tłumacza — pokazywane drobnym drukiem
 * pod nazwą angielską (zamiast polskiej, której tłumacz z Włoch czy Korei nie zna).
 * Klucz = id grupy z katalogu (`deploy/translation-catalog.cjs`). Brak wpisu → podpis się nie pokazuje.
 * Celowo tutaj, a nie w plikach locale: to interfejs narzędzia dla tłumaczy, nie tekst dla gości.
 */
type Names = { it: string; ko: string; zh: string }

const N: Record<string, Names> = {
  'locale:landing': { it: 'Pagina di iscrizione — intestazione e informazioni sull’evento', ko: '등록 페이지 — 머리말과 행사 정보', zh: '报名页面 — 页眉与活动信息' },
  'locale:lp': { it: 'Pagina dell’evento (landing) — testi di sistema', ko: '행사 소개 페이지 — 시스템 문구', zh: '活动介绍页 — 系统文字' },
  'locale:countdown': { it: 'Conto alla rovescia per l’apertura delle iscrizioni', ko: '등록 시작까지 카운트다운', zh: '报名开放倒计时' },
  'locale:waitlist': { it: 'Lista d’attesa («Avvisami»)', ko: '대기자 명단(“알림 받기”)', zh: '候补名单（“通知我”）' },
  'locale:nav': { it: 'Modulo — navigazione', ko: '신청서 — 이동 버튼', zh: '表单 — 导航' },
  'locale:stepper': { it: 'Modulo — nomi dei passaggi', ko: '신청서 — 단계 이름', zh: '表单 — 步骤名称' },
  'locale:draft': { it: 'Modulo — iscrizione non completata (bozza)', ko: '신청서 — 작성 중인 신청(임시 저장)', zh: '表单 — 未完成的报名（草稿）' },
  'locale:applicant': { it: 'Modulo — passaggio «I tuoi dati» (richiedente)', ko: '신청서 — “내 정보” 단계(신청자)', zh: '表单 — “您的资料”步骤（报名人）' },
  'locale:community': { it: 'Modulo — campo «Comunità»', ko: '신청서 — “공동체” 항목', zh: '表单 — “团体”栏' },
  'locale:participants': { it: 'Modulo — passaggio «Partecipanti»', ko: '신청서 — “참가자” 단계', zh: '表单 — “参加者”步骤' },
  'locale:prefs': { it: 'Modulo — passaggio «Preferenze e allergie»', ko: '신청서 — “선호 사항과 알레르기” 단계', zh: '表单 — “偏好与过敏”步骤' },
  'locale:decl': { it: 'Dichiarazione di partecipazione all’evento collegato', ko: '연계 행사 참가 의사 표시', zh: '参加附属活动的意向声明' },
  'locale:room': { it: 'Modulo — passaggio «Alloggio / camera»', ko: '신청서 — “숙소 / 객실” 단계', zh: '表单 — “住宿 / 房间”步骤' },
  'locale:options': { it: 'Modulo — passaggio «Opzioni e consensi»', ko: '신청서 — “선택 사항과 동의” 단계', zh: '表单 — “选项与同意”步骤' },
  'locale:payment_method': { it: 'Modulo — scelta del metodo di pagamento', ko: '신청서 — 결제 방법 선택', zh: '表单 — 选择付款方式' },
  'locale:summary': { it: 'Modulo — riepilogo', ko: '신청서 — 요약', zh: '表单 — 摘要' },
  'locale:success': { it: 'Schermata dopo l’invio dell’iscrizione', ko: '신청 제출 후 화면', zh: '提交报名后的页面' },
  'locale:cash': { it: 'Dopo l’iscrizione — pagamento in contanti', ko: '신청 후 — 현금 결제', zh: '报名后 — 现金付款' },
  'locale:leader': { it: 'Dopo l’iscrizione — acconto al responsabile della comunità', ko: '신청 후 — 공동체 책임자에게 계약금 납부', zh: '报名后 — 向团体负责人交付订金' },
  'locale:pay': { it: 'Pagamenti: piano, pagamento con carta / online, ritorno dal pagamento', ko: '결제: 일정, 카드 / 온라인 결제, 결제 후 복귀', zh: '付款：分期安排、刷卡 / 在线付款、付款后返回' },
  'locale:manage': { it: 'Pagina dell’iscrizione (link dall’e-mail) — vedere e cambiare l’alloggio', ko: '내 신청 페이지(이메일 링크) — 숙소 확인 및 변경', zh: '报名详情页（邮件中的链接）— 查看和更改住宿' },
  'locale:guest': { it: 'Pagina «Invita un ospite»', ko: '“손님 초대” 페이지', zh: '“邀请嘉宾”页面' },
  'locale:invite': { it: 'Invito personale — conferma della partecipazione', ko: '개인 초대 — 참가 확인', zh: '个人邀请 — 确认参加' },
  'locale:rsvp': { it: 'Iscrizione con un clic (RSVP)', ko: '원클릭 신청(RSVP)', zh: '一键报名（RSVP）' },
  'locale:home': { it: 'Elenco degli eventi (pagina iniziale)', ko: '행사 목록(첫 화면)', zh: '活动列表（首页）' },
  'locale:content': { it: 'Blocchi di contenuto: ospiti speciali, relatori', ko: '콘텐츠 블록: 특별 손님, 강사', zh: '内容区块：特邀嘉宾、讲员' },
  'locale:common': { it: 'Pulsanti e messaggi comuni', ko: '공통 버튼과 메시지', zh: '通用按钮与提示' },
  'locale:desk': { it: 'Reception — postazione di accoglienza (personale)', ko: '접수 데스크(운영진 화면)', zh: '接待处（工作人员页面）' },
  'locale:admin': { it: 'Pannello di amministrazione — menu (fuori ambito)', ko: '관리자 패널 — 메뉴(검토 범위 밖)', zh: '管理后台 — 菜单（不在审阅范围内）' },
  'mail:signature': { it: 'E-mail: firma', ko: '이메일: 서명', zh: '邮件：署名' },
  'mail:greetingLine': { it: 'E-mail: saluto', ko: '이메일: 인사말', zh: '邮件：问候语' },
  'mail:addonMailLines': { it: 'E-mail: riga «Extra»', ko: '이메일: “추가 항목” 줄', zh: '邮件：“附加项目”一行' },
  'mail:declarationMailLines': { it: 'E-mail: dichiarazione di partecipazione', ko: '이메일: 참가 의사 표시', zh: '邮件：参加意向声明' },
  'mail:accommodationLines': { it: 'E-mail: righe sull’alloggio', ko: '이메일: 숙소 안내 줄', zh: '邮件：住宿说明' },
  'mail:paymentLines': { it: 'E-mail: come pagare', ko: '이메일: 결제 방법', zh: '邮件：如何付款' },
  'mail:scheduleLines': { it: 'E-mail: piano dei pagamenti', ko: '이메일: 납부 일정', zh: '邮件：付款安排' },
  'mail:buttonMail': { it: 'E-mail: pulsante e link alternativo', ko: '이메일: 버튼과 대체 링크', zh: '邮件：按钮与备用链接' },
  'mail:inviteEmail': { it: 'E-mail: invito', ko: '이메일: 초대', zh: '邮件：邀请' },
  'mail:preconfirmedEmail': { it: 'E-mail: iscrizione confermata dall’organizzatore', ko: '이메일: 주최 측이 확정한 신청', zh: '邮件：主办方已确认的报名' },
  'mail:CONFIRMATION': { it: 'E-mail: conferma dell’iscrizione', ko: '이메일: 신청 확인', zh: '邮件：报名确认' },
  'mail:INVITE_CONFIRMED': { it: 'E-mail: invito confermato', ko: '이메일: 초대 확정', zh: '邮件：邀请已确认' },
  'mail:GUEST_INVITE_LINK': { it: 'E-mail: link «Invita un ospite»', ko: '이메일: “손님 초대” 링크', zh: '邮件：“邀请嘉宾”链接' },
  'mail:ACCOMMODATION_CHANGED': { it: 'E-mail: alloggio modificato', ko: '이메일: 숙소 변경', zh: '邮件：住宿已更改' },
  'mail:REGISTRATION_REMINDER': { it: 'E-mail: promemoria dell’iscrizione non completata', ko: '이메일: 미완료 신청 알림', zh: '邮件：未完成报名提醒' },
  'mail:WAITLIST_OPEN': { it: 'E-mail: le iscrizioni sono aperte (lista d’attesa)', ko: '이메일: 등록 시작 안내(대기자 명단)', zh: '邮件：报名已开放（候补名单）' },
  'mail:PAYMENT_DUE_SOON': { it: 'E-mail: promemoria della rata / pagamento in ritardo', ko: '이메일: 납부 알림 / 연체', zh: '邮件：付款提醒 / 逾期未付' },
  'mail:PAYMENT_RECEIVED': { it: 'E-mail: pagamento ricevuto', ko: '이메일: 입금 확인', zh: '邮件：已收到付款' },
  'mail:PAYMENT_REFUNDED': { it: 'E-mail: rimborso del pagamento', ko: '이메일: 환불', zh: '邮件：退款' },
  'shared:paymentPlan': { it: 'Nomi delle rate (piano dei pagamenti)', ko: '분납 회차 이름(납부 일정)', zh: '各期款项名称（付款安排）' },
  'shared:diets': { it: 'Diete', ko: '식단', zh: '饮食类型' },
  'shared:addons': { it: 'Extra a disponibilità limitata (letto aggiuntivo, lettino) e messaggi', ko: '수량 한정 추가 항목(보조 침대, 유아용 침대)과 메시지', zh: '限量附加项目（加床、婴儿床）及提示' },
  'shared:pricing': { it: 'Messaggi sulle camere', ko: '객실 안내 메시지', zh: '房间提示' },
  'shared:declarations': { it: 'Dichiarazione di partecipazione — testo predefinito', ko: '참가 의사 표시 — 기본 문구', zh: '参加意向声明 — 预设文字' },
  'shared:card': { it: 'Scheda del partecipante — testi predefiniti', ko: '참가자 카드 — 기본 문구', zh: '参加者卡 — 预设文字' },
  'shared:landing': { it: 'Pagina dell’evento — dizionari', ko: '행사 소개 페이지 — 용어 목록', zh: '活动介绍页 — 词表' },
  'shared:liveScreen': { it: 'Schermo in diretta', ko: '실시간 화면', zh: '实时屏幕' },
  'shared:guestGroups': { it: 'Gruppi di ospiti', ko: '손님 그룹', zh: '嘉宾分组' },
  'shared:linkPreview': { it: 'Anteprima del link', ko: '링크 미리보기', zh: '链接预览' },
}

/** Nazwa sekcji w języku tłumacza; `undefined` dla EN (nazwa angielska już jest) i dla grup bez wpisu. */
export function translatorGroupName(groupId: string, lang: string): string | undefined {
  const n = N[groupId]
  return n && (lang === 'it' || lang === 'ko' || lang === 'zh') ? n[lang] : undefined
}
