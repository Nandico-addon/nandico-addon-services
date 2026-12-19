'use strict';

const { urmilaConfig, validateEnvironment } = require('./config');
const { planJobs } = require('./workflow');
const { UrmilaHimsProvider } = require('./provider');

module.exports = {
  id: 'urmila', createConfig: urmilaConfig, validateEnvironment, planJobs,
  providers: { urmila_hims: UrmilaHimsProvider }, urmilaConfig, UrmilaHimsProvider,
};
