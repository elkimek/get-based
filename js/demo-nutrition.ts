// demo-nutrition.js — rolling, synthetic meal histories for Demo Alex/Sarah.

type DemoSex = 'male' | 'female';
type DemoMealType = 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink';
interface DemoLabel { servingSizeText: string; consumedAmount: number; consumedUnit: 'servings' }
interface DemoProfile {
  id: 'alex' | 'sarah'; timeZone: 'America/Denver' | 'Europe/Prague'; timezoneOffsetMinutes: number;
  targets: { configured: true; energyKcal: number; proteinBasis: 'active'; proteinGPerKg: number; proteinFixedG: number; carbohydrateG: number; fatG: number; fiberG: number; fluidMl: number; sugarG: number; sodiumMg: number; widgetNutrients: Array<'proteinG' | 'fiberG' | 'fluidMl' | 'sodiumMg' | 'ironMg'> };
}
interface TemplateBase { day: number; time: number; type: DemoMealType; name: string }
interface FoodTemplate extends TemplateBase { fluid?: never; grams: number; items: readonly [string]; nutrients: ReturnType<typeof nutrients>; kind?: 'label'; label?: DemoLabel }
interface DrinkTemplate extends TemplateBase { fluid: 650 | 750; grams?: never; items?: never; nutrients?: never; kind?: never; label?: never }
type MealTemplate = FoodTemplate | DrinkTemplate;
interface DemoEstimateSource {
  kind: 'ai-label-scan' | 'ai-photo-estimate'; provider: 'demo'; model: 'demo-v1'; modelDisplay: 'Bundled demo estimate'; analysisKind: 'nutrition-label' | 'meal-photo'; analyzedAt: string; demo: true;
  nutrientBasis: 'label-transcription' | 'model-estimated-from-food-identity-and-portions';
  review: { editedNutrients: string[]; editedComponentIdentities: string[]; reviewedAt: string };
  label?: DemoLabel & { labelBasis: 'per serving' };
  aiNutritionEstimate?: { version: 1; nutrientKeys: string[]; estimatedAt: string };
}
export interface DemoNutritionFields {
  nutrition: { version: 1; exportedAt: string; includesPhotos: false; meals: ReturnType<typeof buildMeal>[] };
  nutritionTargets: DemoProfile['targets']; nutritionContextDays: 30;
  contextSourceSettings: Record<string, unknown> & { 'meals-nutrition': true };
}
export type DemoNutritionResult<Data> = Data extends readonly unknown[] | ((...args: never[]) => unknown) | (abstract new (...args: never[]) => unknown)
  ? Data : Data extends object
    ? { [Key in keyof Data]: Key extends keyof DemoNutritionFields ? DemoNutritionFields[Key] : string extends Key ? Data[Key] | DemoNutritionFields[keyof DemoNutritionFields] : Data[Key] } & DemoNutritionFields
    : Data;

const DEMO_NOTE = 'Synthetic demo meal. Illustrative AI estimates, not a real dietary record.';
const DEMO_HISTORY_DAYS = 30;

function nutrients(energyKcal: number, proteinG: number, carbohydrateG: number, fatG: number, fiberG: number, detailed: { ironMg?: number; cholesterolMg?: number } = {}) {
  const scale = Math.max(0.35, energyKcal / 650);
  // Keep every current nutrient slot demonstrable. These are
  // deliberately synthetic starting estimates and meal-specific values below
  // override them where the demo story calls for a more distinctive profile.
  const illustrativeDetails = {
    sugarG: round(11 * scale),
    addedSugarG: 0,
    saturatedFatG: round(4.5 * scale),
    transFatG: 0,
    cholesterolMg: 0,
    omega3G: round(0.6 * scale),
    sodiumMg: round(620 * scale, 0),
    potassiumMg: round(1100 * scale, 0),
    calciumMg: round(220 * scale, 0),
    ironMg: round(5.5 * scale),
    magnesiumMg: round(170 * scale, 0),
    zincMg: round(4.5 * scale),
    phosphorusMg: round(650 * scale, 0),
    copperMg: round(0.8 * scale),
    manganeseMg: round(1.8 * scale),
    seleniumMcg: round(42 * scale),
    vitaminAMcgRae: round(520 * scale, 0),
    vitaminCMg: round(55 * scale),
    vitaminDMcg: round(3 * scale),
    vitaminEMg: round(4.8 * scale),
    vitaminKMcg: round(140 * scale, 0),
    thiaminMg: round(0.55 * scale),
    riboflavinMg: round(0.65 * scale),
    niacinMg: round(8 * scale),
    vitaminB6Mg: round(0.8 * scale),
    folateMcgDfe: round(240 * scale, 0),
    vitaminB12Mcg: round(1.8 * scale),
    cholineMg: round(180 * scale, 0),
    waterG: round(210 * scale, 0),
  };
  return { energyKcal, proteinG, carbohydrateG, fatG, fiberG, ...illustrativeDetails, ...detailed };
}

const PROFILE_MEAL_NAMES = {
  male: `Mediterranean chicken quinoa bowl|Baked salmon, potatoes and green beans/Spinach mushroom omelet with rye toast|Lentil tomato soup with sourdough/Turkey avocado wholegrain wrap|High-protein yogurt cup|Beef vegetable stir-fry with brown rice/Tuna and white bean salad|Chickpea vegetable curry with basmati rice/Greek yogurt berries oats and walnuts|Roast chicken sweet potato and broccoli/Tofu soba edamame bowl|Shrimp tomato whole-wheat pasta/Chicken hummus vegetable plate|Three-bean turkey chili`,
  female: `Overnight oats berries and pumpkin seeds|Lentil beet and arugula salad|Salmon buckwheat and broccoli bowl/Tofu scramble spinach and rye toast|Turkey quinoa roasted pepper bowl|Beef spinach skillet with potatoes/Chia pudding with fortified oat drink|Chickpea tahini vegetable plate|Cod white bean and tomato stew/Pea protein berry shake|Chicken red lentil soup|Tofu rice noodles and bok choy/Eggs spinach toast and kiwi|Sardine potato green salad|Turkey meatballs polenta and kale/Buckwheat porridge pear and walnuts|Beef hummus vegetable wrap|Red lentil curry with brown rice/Egg and white bean breakfast plate|Salmon quinoa citrus salad`,
};

function mealTemplates(sex: DemoSex) {
  let mealIndex = 0;
  const templates: MealTemplate[] = PROFILE_MEAL_NAMES[sex].split('/').flatMap((dayNames, day) => {
    const names = dayNames.split('|');
    return names.map((name, slot) => {
      const female = sex === 'female';
      const snack = !female && names.length === 3 && slot === 1;
      const type = female ? (['breakfast', 'lunch', 'dinner'] as const)[slot]! : snack ? 'snack' : slot === 0 ? 'lunch' : 'dinner';
      const time = female ? [490, 760, 1140][slot]! : snack ? 930 : slot === 0 ? 710 : 1160;
      const mealSlot = female ? slot : slot === 0 ? 0 : 1;
      const energyKcal = snack ? 190 : (female ? [500, 630, 700] : [700, 790])[mealSlot]! + (day % 3) * 20;
      const proteinG = snack ? 24 : (female ? [25, 40, 46] : [48, 53])[mealSlot]!;
      const fatG = round(energyKcal * (snack ? 0.14 : 0.32) / 9);
      const carbohydrateG = round((energyKcal - proteinG * 4 - fatG * 9) / 4);
      const fiberG = snack ? 1 : round(energyKcal / 48);
      const detailed: { ironMg?: number; cholesterolMg?: number } = {};
      if (female && [1, 3, 5, 7, 9, 11, 14, 16].includes(mealIndex)) detailed.ironMg = 8 + (mealIndex % 3) * 0.6;
      if (/omelet|egg/i.test(name)) detailed.cholesterolMg = 320;
      else if (/shrimp/i.test(name)) detailed.cholesterolMg = 165;
      else if (/salmon|chicken|turkey|beef|tuna|cod|sardine/i.test(name)) detailed.cholesterolMg = 85;
      else if (/yogurt/i.test(name)) detailed.cholesterolMg = 15;
      const label = /yogurt cup|protein berry shake/i.test(name)
        ? { servingSizeText: name.includes('shake') ? '1 bottle (420 mL)' : '1 cup (200 g)', consumedAmount: 1, consumedUnit: 'servings' as const }
        : null;
      const grams = /yogurt cup/i.test(name) ? 200 : /protein berry shake/i.test(name) ? 420 : round(energyKcal * 0.8, 0);
      mealIndex += 1;
      return {
        day, time, type, name, grams, items: [name] as const,
        nutrients: nutrients(energyKcal, proteinG, carbohydrateG, fatG, fiberG, detailed),
        ...(label ? { kind: 'label' as const, label } : {}),
      };
    });
  });
  templates.splice(sex === 'female' ? 3 : 2, 0, { day: 0, time: 930, type: 'drink', name: 'Still water', fluid: (sex === 'female' ? 650 : 750) as 650 | 750 });
  return Array.from({ length: DEMO_HISTORY_DAYS }, (_, day) => templates
    .filter(template => template.day === day % 7)
    .map(template => ({ ...template, day })))
    .flat();
}

function round(value: number, places = 2) {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

function localDateDaysAgo(now: unknown, daysAgo: number) {
  const value = new Date(now as string | number);
  value.setHours(12, 0, 0, 0);
  value.setDate(value.getDate() - daysAgo);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

function eatenAt(localDate: string, minutes: number, timezoneOffsetMinutes: number) {
  const [year, month, day] = localDate.split('-').map(Number);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return new Date(Date.UTC(year!, month! - 1, day!, hour, minute) + timezoneOffsetMinutes * 60_000).toISOString();
}

function linkedComponents(names: readonly [string], grams: number, totals: ReturnType<typeof nutrients>) {
  const componentNutrients = { ...totals };
  const nutrientsPer100g = Object.fromEntries(Object.entries(componentNutrients)
    .map(([key, value]) => [key, round((Number(value) * 100) / grams, 6)]));
  return [{ name: names[0], quantityG: grams, confidence: 0.82, nutrients: componentNutrients, nutrientsPer100g }];
}

function buildMeal(template: MealTemplate, index: number, profile: DemoProfile, now: unknown, dayShift = 0) {
  // Seed completed days only. A demo loaded in the morning must not contain a
  // lunch or dinner timestamp from later that same day.
  const localDate = localDateDaysAgo(now, template.day + 1 + dayShift);
  const timestamp = eatenAt(localDate, template.time, profile.timezoneOffsetMinutes);
  if (template.fluid) {
    return {
      id: `demo-${profile.id}-drink-${template.day}-${index}`,
      name: template.name,
      mealType: 'drink' as const,
      eatenAt: timestamp,
      localDate,
      localTimeMinutes: template.time,
      timezoneOffsetMinutes: profile.timezoneOffsetMinutes,
      timeZone: profile.timeZone,
      note: DEMO_NOTE,
      nutrients: { fluidMl: template.fluid, plainWaterMl: template.fluid },
      components: [], images: [], reviewed: true as const,
      createdAt: timestamp, updatedAt: timestamp,
      source: { kind: 'manual-water' as const, recordedAt: timestamp, demo: true as const },
    };
  }
  const sourceKind = template.kind === 'label' ? 'ai-label-scan' : 'ai-photo-estimate';
  const source: DemoEstimateSource = {
    kind: sourceKind,
    provider: 'demo',
    model: 'demo-v1',
    modelDisplay: 'Bundled demo estimate',
    analysisKind: sourceKind === 'ai-label-scan' ? 'nutrition-label' : 'meal-photo',
    analyzedAt: timestamp,
    demo: true,
    nutrientBasis: sourceKind === 'ai-label-scan' ? 'label-transcription' : 'model-estimated-from-food-identity-and-portions',
    review: { editedNutrients: [], editedComponentIdentities: [], reviewedAt: timestamp },
  };
  if (template.label) source.label = { ...(template.label as DemoLabel), labelBasis: 'per serving' };
  else source.aiNutritionEstimate = { version: 1, nutrientKeys: Object.keys(template.nutrients), estimatedAt: timestamp };
  return {
    id: `demo-${profile.id}-meal-${template.day}-${index}`,
    name: template.name,
    mealType: template.type,
    eatenAt: timestamp,
    localDate,
    localTimeMinutes: template.time,
    timezoneOffsetMinutes: profile.timezoneOffsetMinutes,
    timeZone: profile.timeZone,
    note: DEMO_NOTE,
    nutrients: { ...(template.nutrients as ReturnType<typeof nutrients>) },
    components: linkedComponents(template.items, template.grams, template.nutrients),
    assumptions: [],
    warnings: ['Illustrative; review before use.'],
    confidence: 0.82,
    images: [], reviewed: true as const,
    createdAt: timestamp, updatedAt: timestamp,
    source,
    ...(index % 5 === 0 ? { responseCheckIn: { satiety2h: index % 10 === 0 ? 3 : 2, energy2h: index % 15 === 0 ? 3 : 2 } } : {}),
  };
}

const profiles: Record<DemoSex, DemoProfile> = {
  male: {
    id: 'alex', timeZone: 'America/Denver', timezoneOffsetMinutes: 360,
    targets: { configured: true, energyKcal: 2400, proteinBasis: 'active', proteinGPerKg: 1.6, proteinFixedG: 130, carbohydrateG: 240, fatG: 80, fiberG: 35, fluidMl: 3000, sugarG: 55, sodiumMg: 2300, widgetNutrients: ['proteinG', 'fiberG', 'fluidMl', 'sodiumMg'] },
  },
  female: {
    id: 'sarah', timeZone: 'Europe/Prague', timezoneOffsetMinutes: -120,
    targets: { configured: true, energyKcal: 2100, proteinBasis: 'active', proteinGPerKg: 1.6, proteinFixedG: 105, carbohydrateG: 230, fatG: 70, fiberG: 30, fluidMl: 2400, sugarG: 45, sodiumMg: 2000, widgetNutrients: ['proteinG', 'fiberG', 'ironMg', 'fluidMl'] },
  },
};

export function addDemoNutrition<Data>(data: Data, sex: unknown = 'male', { now = new Date() }: { now?: unknown } = {}): DemoNutritionResult<Data> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data as DemoNutritionResult<Data>;
  const profile = sex === 'female' ? profiles.female : profiles.male;
  const nowMs = new Date(now as string | number).getTime();
  const generatedAt = new Date(nowMs).toISOString();
  const templates = mealTemplates(sex === 'female' ? 'female' : 'male');
  const latestDay0 = templates.filter(item => item.day === 0).reduce((max, item) => Math.max(max, item.time), 0);
  const day0LatestTs = Date.parse(eatenAt(localDateDaysAgo(now, 1), latestDay0, profile.timezoneOffsetMinutes));
  const dayShift = Number.isFinite(nowMs) && day0LatestTs > nowMs ? 1 : 0;
  (data as { nutrition?: DemoNutritionFields['nutrition'] }).nutrition = {
    version: 1,
    exportedAt: generatedAt,
    includesPhotos: false,
    meals: templates.map((meal, index) => buildMeal(meal, index, profile, now, dayShift)),
  };
  (data as { nutritionTargets?: DemoNutritionFields['nutritionTargets'] }).nutritionTargets = { ...profile.targets, widgetNutrients: [...profile.targets.widgetNutrients] };
  (data as { nutritionContextDays?: DemoNutritionFields['nutritionContextDays'] }).nutritionContextDays = 30;
  (data as { contextSourceSettings?: DemoNutritionFields['contextSourceSettings'] }).contextSourceSettings = { ...(((data as { contextSourceSettings?: unknown }).contextSourceSettings || {}) as object), 'meals-nutrition': true };
  return data as DemoNutritionResult<Data>;
}

export { DEMO_NOTE };
