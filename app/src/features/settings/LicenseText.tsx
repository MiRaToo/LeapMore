import licenseText from '../../../../LICENSE?raw';

export function LicenseText() {
  return <pre className="about-license-text" tabIndex={0}>{licenseText}</pre>;
}
