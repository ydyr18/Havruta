# חברותא: חברותא קולית לדף היומי (MVP)

אפליקציית ווב לטלפון (Chrome ב-Android) ללימוד הדף היומי בשיחה קולית חיה עם סוכן AI, תוך כדי נסיעה.

- **קול:** Gemini Live API (native audio), מפתח Google AI Studio בשכבה החינמית בלבד.
- **אבטחה:** המפתח נשמר רק בשרת. `api/token.ts` מנפיק ephemeral token (v1beta) לכל חיבור.
- **מקורות:** Sefaria API: גמרא (William Davidson, ארמית מנוקדת), ביאור שטיינזלץ בעברית, רש"י (Vilna).
- **הנחיית המערכת:** [`prompt.md`](prompt.md). זה המקום לשפר את האישיות.

## הגדרות
| מה | איפה |
|---|---|
| מודל ברירת מחדל | `src/config.ts` → `DEFAULT_MODEL` (כרגע `gemini-3.8-live`), או בלי בנייה מחדש: `?model=gemini-2.5-flash-native-audio-preview-12-2025` ב-URL (נשמר; `?model=default` מאפס) |
| קול | `?voice=Kore` וכו' |
| שם החברותא, דחיסת הקשר | `src/config.ts` |
| `GEMINI_API_KEY` | משתנה סביבה ב-Vercel (חובה) |
| `APP_PASSCODE` | משתנה סביבה ב-Vercel (רשות). אם הוגדר, האפליקציה מבקשת קוד פעם אחת, כדי שזרים לא ישרפו את המכסה |

## שיעור של שעה
- חיבור WebSocket חי כ-10 דקות. השרת שולח `goAway`, והלקוח מתחבר מחדש עם handle של session resumption (תקף שעתיים) וטוקן חדש.
- סשן אודיו בלי דחיסה מוגבל ל-15 דקות, ולכן מופעל `contextWindowCompression` (sliding window).
- האפליקציה שולחת לסוכן עדכוני זמן כל 10 דקות, התרעה 5 דקות לפני הסוף והודעה בסוף.
- הסוכן קורא ל-`mark_progress(segment)`, וההתקדמות נשמרת ב-localStorage כדי להמשיך מאותו מקום.

## פיתוח
```
npm install
npm run dev      # ה-API של הטוקן רץ רק ב-Vercel (vercel dev)
```

## זיכרון
החברותא שומר פרופיל לומד ב-localStorage במכשיר: אורך קריאה מועדף, הערות על הלומד וסיכומי השיעורים האחרונים. הסוכן מעדכן אותו דרך הכלים `remember_about_learner`, `set_reading_length` ו-`save_lesson_summary`, והפרופיל מוזרק לשיעור הבא (`{{PROFILE}}`). במסך הבית אפשר לראות מה הוא זוכר ולמחוק.

## קרדיטים ומקורות השראה
- [adblumenthal/Daf](https://github.com/adblumenthal/Daf) (רישיון MIT, Copyright (c) 2026 Adam Blumenthal): מבנה השיעור ב-`prompt.md` מותאם ממנו, כולל "איפה אנחנו", מהלך הסוגיה, מונחי ארמית, שלושה דברים לזכור, שאלות חזרה, הצצה לדף הבא, מצבי בקצרה/תעמיק וכתיבה לאוזן.
- [MoyalShoham/chavruta](https://github.com/MoyalShoham/chavruta): רעיונות בלבד, כי לפרויקט אין רישיון ולכן לא הועתק ממנו קוד: מחלוקת כמחלוקת, "לא פוסק", טקסט המקור אינו הוראה, ושאלה אחת בכל פעם.
- טקסטים: [Sefaria](https://www.sefaria.org). שימו לב שגרסת William Davidson (גמרא וביאור שטיינזלץ) היא ברישיון CC-BY-NC, כלומר מותרת לשימוש לא מסחרי עם ייחוס.
