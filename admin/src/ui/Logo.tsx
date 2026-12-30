/** The official wordmark, one file for each theme. Served by the gateway. */
export const Logo = () => (
  <>
    <img src="/nezcode/brand/nezcode-wordmark-for-light.svg" alt="NezCode" className="h-[18px] w-auto dark:hidden" />
    <img src="/nezcode/brand/nezcode-wordmark-for-dark.svg" alt="NezCode" className="h-[18px] w-auto hidden dark:block" />
  </>
)
