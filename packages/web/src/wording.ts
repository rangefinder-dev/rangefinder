/**
 * A hosted tenant has no config file to edit: its admins set everything in the app. So the words that
 * point at "the config file" say "the default" there instead. Set once by the Settings area.
 */
let hosted = false;

export const setHostedWording = (on: boolean): void => {
  hosted = on;
};

export const hostedWords = (text: string): string =>
  hosted
    ? text
        .replace(/Returned (.+?) to the config file's value/g, 'Returned $1 to its default')
        .replace(/to the config file's value/g, 'to its default')
        .replace(/the config file's value is in use/g, 'the default is in use')
        .replace(/From the config file\./g, 'The default.')
        .replace(/The rest: from the config file\./g, 'The rest: the default.')
        .replace(/Admins are listed in the config file\./g, 'Admins are set under People and access.')
        .replace(/the config file allows/gi, 'the platform allows')
        .replace(/the config file lists/g, 'the platform lists')
        .replace(/the config file/g, 'the platform')
    : text;
