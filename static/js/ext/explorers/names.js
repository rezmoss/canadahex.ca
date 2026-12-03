// Explorer names: an adjective and a Canadian animal, picked by the presence service from the browser's random id
// (workers/presence/src/index.js sends them as [adjective, animal] indices). 32 of each: the service's ADJ and
// ANIMAL must match these lengths. French puts the adjective after the noun and agrees it with the noun's gender.
import { LANG } from "../../i18n.js";

// [English, French masculine, French feminine]
const ADJ = [
  ["Curious", "curieux", "curieuse"], ["Brave", "brave", "brave"], ["Wandering", "vagabond", "vagabonde"],
  ["Swift", "rapide", "rapide"], ["Clever", "futé", "futée"], ["Gentle", "doux", "douce"], ["Bold", "hardi", "hardie"],
  ["Quiet", "tranquille", "tranquille"], ["Jolly", "joyeux", "joyeuse"], ["Lucky", "chanceux", "chanceuse"],
  ["Northern", "boréal", "boréale"], ["Mighty", "puissant", "puissante"], ["Sleepy", "endormi", "endormie"],
  ["Happy", "heureux", "heureuse"], ["Wise", "sage", "sage"], ["Daring", "audacieux", "audacieuse"],
  ["Dreamy", "rêveur", "rêveuse"], ["Merry", "gai", "gaie"], ["Nimble", "agile", "agile"], ["Proud", "fier", "fière"],
  ["Sunny", "radieux", "radieuse"], ["Calm", "calme", "calme"], ["Keen", "vif", "vive"],
  ["Cheerful", "enjoué", "enjouée"], ["Restless", "infatigable", "infatigable"], ["Patient", "patient", "patiente"],
  ["Plucky", "intrépide", "intrépide"], ["Starry", "étoilé", "étoilée"], ["Frosty", "givré", "givrée"],
  ["Golden", "doré", "dorée"], ["Misty", "brumeux", "brumeuse"], ["Roaming", "nomade", "nomade"],
];

// [English, French, French gender]
const ANIMAL = [
  ["Moose", "Orignal", "m"], ["Beaver", "Castor", "m"], ["Loon", "Huard", "m"], ["Caribou", "Caribou", "m"],
  ["Lynx", "Lynx", "m"], ["Puffin", "Macareux", "m"], ["Orca", "Épaulard", "m"], ["Narwhal", "Narval", "m"],
  ["Bison", "Bison", "m"], ["Otter", "Loutre", "f"], ["Owl", "Chouette", "f"], ["Heron", "Héron", "m"],
  ["Fox", "Renard", "m"], ["Wolf", "Loup", "m"], ["Marmot", "Marmotte", "f"], ["Raven", "Corbeau", "m"],
  ["Seal", "Phoque", "m"], ["Walrus", "Morse", "m"], ["Salmon", "Saumon", "m"], ["Elk", "Wapiti", "m"],
  ["Bear", "Ours", "m"], ["Chickadee", "Mésange", "f"], ["Goose", "Bernache", "f"], ["Hare", "Lièvre", "m"],
  ["Porcupine", "Porc-épic", "m"], ["Muskox", "Bœuf musqué", "m"], ["Whale", "Baleine", "f"], ["Eagle", "Aigle", "m"],
  ["Falcon", "Faucon", "m"], ["Marten", "Martre", "f"], ["Bighorn", "Mouflon", "m"], ["Pika", "Pica", "m"],
];

export const NAME_COUNTS = [ADJ.length, ANIMAL.length];

export function explorerName(nm) {
  const a = ADJ[nm?.[0]] || ADJ[0];
  const b = ANIMAL[nm?.[1]] || ANIMAL[0];
  return LANG === "fr" ? `${b[1]} ${b[2] === "f" ? a[2] : a[1]}` : `${a[0]} ${b[0]}`;
}
