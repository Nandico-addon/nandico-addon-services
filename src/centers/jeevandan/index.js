'use strict';

const { jeevandanConfig, validateEnvironment } = require('./config');
const { planJobs } = require('./workflow');
const { JeevandanHimsProvider } = require('./provider');

module.exports = {
  id: 'jeevandan', createConfig: jeevandanConfig, validateEnvironment, planJobs,
  providers: { jeevandan_hims: JeevandanHimsProvider },
  jeevandanConfig, JeevandanHimsProvider,
};
